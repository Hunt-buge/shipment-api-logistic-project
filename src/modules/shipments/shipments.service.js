const mongoose = require('mongoose');
const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const shipmentLabelsRepository = require('../shipment_labels/shipment_labels.repository');
const shipmentTransferLogsRepository = require('./shipment_transfer_logs.repository');
const userRolesRepository = require('../user_roles/user_roles.repository');
const accountsService = require('../accounts/accounts.service');
const accountsRepository = require('../accounts/accounts.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const packageTypesService = require('../package_types/package_types.service');
const locationsService = require('../locations/locations.service');
const locationsRepository = require('../locations/locations.repository');
const usersRepository = require('../users/users.repository');
const contactsService = require('../contacts/contacts.service');
const { normalizePhoneNumber, isValidPhoneNumber } = require('../../utils/phone');
const labelLockRepository = require('./label/locks/shipment_label_lock.repository');
const { buildShipmentLabelTemplateData } = require('./label/helpers/labelTemplateData');
const { generateCode128Svg } = require('./label/helpers/barcode');
const { generateQrCodeSvg } = require('./label/helpers/qrcode');
const { buildShipmentLabelHtml } = require('./label/builders/buildShipmentLabelHtml');
const { renderShipmentLabel } = require('./label/renderers/renderShipmentLabel');
const labelStorageAdapter = require('./label/storage/labelStorageAdapter');
const { resolveNetworkFulfillmentProvider } = require('./networkFulfillmentProviderResolver');

const MAX_TRACKING_RETRIES = 12;
const MAX_CREATE_RETRIES = 5;
const LOCK_TTL_MS = Number(process.env.SHIPMENT_LABEL_LOCK_TTL_MS || 60000);
const LOCK_EXTEND_INTERVAL_MS = Number(process.env.SHIPMENT_LABEL_LOCK_EXTEND_INTERVAL_MS || 25000);
const STORAGE_MAX_ATTEMPTS = 3;
const STORAGE_RETRY_BASE_MS = Number(process.env.SHIPMENT_LABEL_STORAGE_RETRY_BASE_MS || 200);
const TERMINAL_ASSIGNMENT_STATUSES = new Set(['delivered', 'returned', 'cancelled']);

function computeChecksum(core11) {
    const sum = core11.split('').reduce((acc, digit) => acc + Number(digit), 0);
    return String((10 - (sum % 10)) % 10);
}

function generateTrackingCandidate() {
    const version = '1';
    const timestampPart = String(Date.now()).slice(-3).padStart(3, '0');
    const randomPart = String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
    const core11 = `${version}${timestampPart}${randomPart}`;
    const checksum = computeChecksum(core11);
    return `${core11}${checksum}`;
}

async function generateUniqueTrackingId(session) {
    for (let i = 0; i < MAX_TRACKING_RETRIES; i += 1) {
        const candidate = generateTrackingCandidate();
        const exists = await shipmentsRepository.existsByTrackingId(candidate, { session });

        if (!exists) {
            return candidate;
        }
    }

    throw new Error('shipment_tracking_generation_failed');
}

function isDuplicateKeyError(error) {
    return Boolean(error && error.code === 11000);
}

// Only the tracking_id collision is safe to silently retry from the shipment
// create loop — any other unique-index collision (e.g. contacts) signals a
// real validation problem that must surface as itself, not as
// shipment_tracking_generation_failed after exhausting retries.
function isTrackingIdDuplicateKeyError(error) {
    if (!isDuplicateKeyError(error)) {
        return false;
    }

    const keyPattern = error.keyPattern || {};
    const keyValue = error.keyValue || {};

    return Object.prototype.hasOwnProperty.call(keyPattern, 'tracking_id')
        || Object.prototype.hasOwnProperty.call(keyValue, 'tracking_id');
}

function ensureValidPhone(phone, errorCode) {
    const normalized = normalizePhoneNumber(phone);

    if (!normalized || !isValidPhoneNumber(normalized)) {
        throw new Error(errorCode);
    }

    return normalized;
}

async function validateCity(cityId, prefix) {
    const city = await destinationsRepository.findById(cityId);

    if (!city) {
        throw new Error(`${prefix}_not_found`);
    }

    if (city.type !== 'city') {
        throw new Error(`${prefix}_not_city`);
    }

    if (!city.is_active) {
        throw new Error(`${prefix}_not_active`);
    }

    return city;
}

function resolveCreateShipmentContext(payload, { account }) {
    if (!account) {
        throw new Error('shipment_legacy_lifecycle_unsupported');
    }

    const activeAccountId = String(account._id);

    if (String(account.account_type) === 'logistics') {
        const derivedFulfillmentType = 'network';
        const derivedOwnerAccountId = activeAccountId;
        const derivedFulfillmentAccountId = activeAccountId;

        if (
            payload.fulfillment_type !== undefined
            && payload.fulfillment_type !== null
            && payload.fulfillment_type !== derivedFulfillmentType
        ) {
            throw new Error('shipment_logistics_fulfillment_type_must_be_network');
        }

        if (
            payload.owner_account_id !== undefined
            && payload.owner_account_id !== null
            && String(payload.owner_account_id) !== derivedOwnerAccountId
        ) {
            throw new Error('shipment_logistics_owner_account_mismatch');
        }

        if (
            payload.fulfillment_account_id !== undefined
            && payload.fulfillment_account_id !== null
            && String(payload.fulfillment_account_id) !== derivedFulfillmentAccountId
        ) {
            throw new Error('shipment_logistics_fulfillment_account_mismatch');
        }

        return {
            owner_account_id: derivedOwnerAccountId,
            fulfillment_account_id: derivedFulfillmentAccountId,
            fulfillment_type: derivedFulfillmentType,
            operator_account_id: payload.operator_account_id ? String(payload.operator_account_id) : null,
            from_city_id: String(payload.from_city_id),
            _is_logistics_context: true,
        };
    }

    if (String(account.account_type) !== 'customer') {
        throw new Error('shipment_legacy_lifecycle_unsupported');
    }

    if (
        payload.owner_account_id !== undefined
        && payload.owner_account_id !== null
        && String(payload.owner_account_id) !== activeAccountId
    ) {
        throw new Error('shipment_owner_account_context_mismatch');
    }

    if (payload.fulfillment_type === 'private') {
        if (payload.fulfillment_account_id !== undefined && payload.fulfillment_account_id !== null) {
            throw new Error('shipment_customer_fulfillment_account_not_allowed');
        }

        return {
            owner_account_id: activeAccountId,
            fulfillment_account_id: activeAccountId,
            operator_account_id: payload.operator_account_id ? String(payload.operator_account_id) : null,
            from_city_id: String(payload.from_city_id),
            _is_logistics_context: false,
        };
    }

    // Customer + network fulfillment.
    // Network request_pickup is managed by the operator/Shanoo network by default.
    // Any client-provided fulfillment_account_id is intentionally ignored for this scenario;
    // operator settings resolve the concrete fulfillment provider downstream.
    if (payload.handover_method === 'request_pickup') {
        return {
            owner_account_id: activeAccountId,
            fulfillment_account_id: null,
            operator_account_id: null,
            from_city_id: String(payload.from_city_id),
            to_city_id: String(payload.to_city_id),
            delivery_type: payload.delivery_type,
            handover_method: payload.handover_method,
            fulfillment_type: payload.fulfillment_type,
            _is_logistics_context: false,
            _is_network_request_pickup: true,
        };
    }

    if (!payload.fulfillment_account_id) {
        throw new Error('shipment_fulfillment_account_required');
    }

    return {
        owner_account_id: activeAccountId,
        fulfillment_account_id: String(payload.fulfillment_account_id),
        operator_account_id: payload.operator_account_id ? String(payload.operator_account_id) : null,
        from_city_id: String(payload.from_city_id),
        _is_logistics_context: false,
    };
}

async function resolveOperatorAccountForNetworkRequestPickup(context) {
    if (!context._is_network_request_pickup) {
        return context;
    }

    const operatorAccount = await accountsService.getOperatorAccount();

    if (!operatorAccount || !operatorAccount.is_active) {
        throw new Error('shipment_operator_account_not_configured');
    }

    const operatorAccountId = String(operatorAccount._id);
    const resolvedProvider = await resolveNetworkFulfillmentProvider({
        operatorAccount,
        ownerAccount: null,
        from_city_id: context.from_city_id,
        to_city_id: context.to_city_id,
        delivery_type: context.delivery_type,
        handover_method: context.handover_method,
        fulfillment_type: context.fulfillment_type,
    });

    context.operator_account_id = operatorAccountId;
    context.fulfillment_account_id = resolvedProvider.fulfillment_account_id;
    return context;
}

async function validateCreateAccounts(payload, context) {
    if (context._is_logistics_context) {
        const ownerAccount = await accountsService.getAccountById(context.owner_account_id);

        if (!ownerAccount) {
            throw new Error('shipment_logistics_owner_account_not_found');
        }
    }

    const effectiveFulfillmentType = context.fulfillment_type ?? payload.fulfillment_type;

    if (effectiveFulfillmentType === 'network') {
        const fulfillmentAccount = await accountsService.getAccountById(context.fulfillment_account_id);

        if (!fulfillmentAccount) {
            throw new Error('shipment_fulfillment_account_not_found');
        }
    }
}

const SHIPMENT_CONTACT_ERROR_MAP = {
    sender: {
        contact_not_found: 'shipment_sender_contact_not_found',
        contact_phone_mismatch: 'shipment_sender_contact_phone_mismatch',
        contact_phone_invalid: 'shipment_sender_phone_invalid',
        contact_external_id_phone_conflict: 'shipment_sender_external_id_phone_conflict',
        contact_external_id_mismatch: 'shipment_sender_external_id_mismatch',
        contact_external_id_not_set_on_contact: 'shipment_sender_external_id_not_on_contact',
        // Distinct from external_id_phone_conflict: the external_id is taken
        // by another row in the same account, which is a per-account
        // uniqueness violation, not a phone-vs-external_id resolution split.
        contact_duplicate_external_id: 'shipment_sender_external_id_taken',
        // Surfaced when a write race violates (account_id, phone_number)
        // during shipment-side resolution. The shipment caller should retry
        // the whole request — we cannot recover safely inside the aborted
        // transaction.
        contact_duplicate_phone: 'shipment_sender_contact_persistence_conflict',
    },
    recipient: {
        contact_not_found: 'shipment_recipient_contact_not_found',
        contact_phone_mismatch: 'shipment_recipient_contact_phone_mismatch',
        contact_phone_invalid: 'shipment_recipient_phone_invalid',
        contact_external_id_phone_conflict: 'shipment_recipient_external_id_phone_conflict',
        contact_external_id_mismatch: 'shipment_recipient_external_id_mismatch',
        contact_external_id_not_set_on_contact: 'shipment_recipient_external_id_not_on_contact',
        contact_duplicate_external_id: 'shipment_recipient_external_id_taken',
        contact_duplicate_phone: 'shipment_recipient_contact_persistence_conflict',
    },
};

async function resolveShipmentSideContact({
    side,
    account_id,
    contact_id,
    external_id,
    name,
    phone_number,
    session,
}) {
    try {
        return await contactsService.resolveShipmentContact(
            { account_id, contact_id, external_id, name, phone_number },
            { session }
        );
    } catch (error) {
        const mapping = SHIPMENT_CONTACT_ERROR_MAP[side] || {};
        const mapped = mapping[error.message];

        if (mapped) {
            throw new Error(mapped);
        }

        throw error;
    }
}

function buildInitialCurrentHolder({ sender, owner_account_id, acquired_at }) {
    if (sender.account_id && sender.location_id) {
        return {
            holder_type: 'location',
            account_id: sender.account_id,
            location_id: sender.location_id,
            user_id: null,
            acquired_at,
        };
    }

    return {
        holder_type: 'account',
        account_id: sender.account_id || owner_account_id,
        location_id: null,
        user_id: null,
        acquired_at,
    };
}

function buildEffectiveCreatePayload(payload, { account }) {
    const effectivePayload = { ...payload };

    if (
        String(account?.account_type || '') === 'customer'
        && effectivePayload.fulfillment_type === 'network'
        && effectivePayload.handover_method === 'request_pickup'
        && Object.prototype.hasOwnProperty.call(effectivePayload, 'fulfillment_account_id')
    ) {
        delete effectivePayload.fulfillment_account_id;
    }

    return effectivePayload;
}

async function createShipment(payload, { created_by, account }) {
    if (!mongoose.isValidObjectId(created_by)) {
        throw new Error('shipment_created_by_invalid');
    }

    const effectivePayload = buildEffectiveCreatePayload(payload, { account });
    const context = resolveCreateShipmentContext(effectivePayload, { account });
    await resolveOperatorAccountForNetworkRequestPickup(context);

    const senderPhone = ensureValidPhone(effectivePayload.sender.phone, 'shipment_sender_phone_invalid');
    const recipientPhone = ensureValidPhone(effectivePayload.recipient.phone, 'shipment_recipient_phone_invalid');

    if (effectivePayload.is_cod === true && Number(effectivePayload.cod_amount) <= 0) {
        throw new Error('shipment_cod_amount_invalid');
    }

    if (effectivePayload.is_cod === false) {
        const codAmount = effectivePayload.cod_amount;
        if (!(codAmount === undefined || codAmount === null || Number(codAmount) === 0)) {
            throw new Error('shipment_cod_amount_invalid');
        }
    }

    if (effectivePayload.delivery_type === 'pickup_location' && !effectivePayload.pickup_location_id) {
        throw new Error('shipment_pickup_location_required');
    }

    await validateCity(context.from_city_id, 'shipment_from_city');
    await validateCity(effectivePayload.to_city_id, 'shipment_to_city');
    await validateCreateAccounts(effectivePayload, context);

    const packageType = await packageTypesService.getPackageTypeById(effectivePayload.package_type_id);

    if (!packageType) {
        throw new Error('shipment_package_type_not_found');
    }

    if (!packageType.is_active) {
        throw new Error('shipment_package_type_inactive');
    }

    if (effectivePayload.sender.account_id) {
        const senderAccount = await accountsService.getAccountById(effectivePayload.sender.account_id);

        if (!senderAccount) {
            throw new Error('shipment_sender_account_not_found');
        }
    }

    if (effectivePayload.sender.location_id) {
        if (!effectivePayload.sender.account_id) {
            throw new Error('shipment_sender_account_required_for_location');
        }

        const senderLocation = await locationsService.getLocationById(effectivePayload.sender.location_id);

        if (!senderLocation) {
            throw new Error('shipment_sender_location_not_found');
        }

        if (!senderLocation.is_active) {
            throw new Error('shipment_sender_location_inactive');
        }

        if (String(senderLocation.account_id) !== String(effectivePayload.sender.account_id)) {
            throw new Error('shipment_sender_location_account_mismatch');
        }
    }

    const session = await mongoose.startSession();

    let shipment = null;
    let packages = [];

    try {
        let lastError = null;

        for (let attempt = 0; attempt < MAX_CREATE_RETRIES; attempt += 1) {
            try {
                await session.withTransaction(async () => {
                    const tracking_id = await generateUniqueTrackingId(session);
                    const createdAt = new Date();
                    const currentHolder = buildInitialCurrentHolder({
                        sender: effectivePayload.sender,
                        owner_account_id: context.owner_account_id,
                        acquired_at: createdAt,
                    });

                    const senderContact = await resolveShipmentSideContact({
                        side: 'sender',
                        account_id: context.owner_account_id,
                        contact_id: effectivePayload.sender_contact_id || null,
                        external_id: effectivePayload.sender_external_id || null,
                        name: effectivePayload.sender.name,
                        phone_number: senderPhone,
                        session,
                    });

                    const recipientContact = await resolveShipmentSideContact({
                        side: 'recipient',
                        account_id: context.owner_account_id,
                        contact_id: effectivePayload.recipient_contact_id || null,
                        external_id: effectivePayload.recipient_external_id || null,
                        name: effectivePayload.recipient.name,
                        phone_number: recipientPhone,
                        session,
                    });

                    shipment = await shipmentsRepository.createShipment(
                        {
                            tracking_id,
                            sender: {
                                name: effectivePayload.sender.name.trim(),
                                phone: senderPhone,
                                account_id: effectivePayload.sender.account_id,
                                location_id: effectivePayload.sender.location_id,
                            },
                            recipient: {
                                name: effectivePayload.recipient.name.trim(),
                                phone: recipientPhone,
                            },
                            sender_contact_id: senderContact.contact_id,
                            recipient_contact_id: recipientContact.contact_id,
                            from_city_id: context.from_city_id,
                            to_city_id: effectivePayload.to_city_id,
                            delivery_type: effectivePayload.delivery_type,
                            handover_method: effectivePayload.handover_method,
                            pickup_location_id: effectivePayload.delivery_type === 'pickup_location' ? effectivePayload.pickup_location_id : null,
                            area: effectivePayload.area,
                            address: effectivePayload.address,
                            package_type_id: effectivePayload.package_type_id,
                            package_count: Number(effectivePayload.package_count),
                            is_cod: effectivePayload.is_cod,
                            cod_amount: effectivePayload.is_cod ? Number(effectivePayload.cod_amount) : 0,
                            unit_price: effectivePayload.unit_price,
                            total_amount: effectivePayload.total_amount,
                            fulfillment_type: context.fulfillment_type ?? effectivePayload.fulfillment_type,
                            owner_account_id: context.owner_account_id,
                            operator_account_id: context.operator_account_id,
                            fulfillment_account_id: context.fulfillment_account_id,
                            reference_number: effectivePayload.reference_number,
                            current_status: 'created',
                            current_holder: currentHolder,
                            active_assignment: null,
                            status_reason_code: null,
                            last_transfer_at: null,
                            created_by,
                        },
                        { session }
                    );

                    const packageRows = Array.from({ length: Number(effectivePayload.package_count) }, (_, idx) => {
                        const package_index = idx + 1;
                        return {
                            shipment_id: shipment._id,
                            package_index,
                            package_tracking_id: `${shipment.tracking_id}-${String(package_index).padStart(2, '0')}`,
                        };
                    });

                    packages = await shipmentPackagesRepository.createMany(packageRows, { session });

                    await shipmentTransferLogsRepository.createTransferLog(
                        {
                            shipment_id: shipment._id,
                            sequence_no: 1,
                            action: 'create_shipment',
                            from_holder: null,
                            to_holder: { ...currentHolder },
                            status_before: null,
                            status_after: 'created',
                            initiated_by_user_id: created_by,
                            confirmed_by_user_id: null,
                            confirmation_method: null,
                            occurred_at: createdAt,
                            confirmed_at: null,
                        },
                        { session }
                    );
                });

                lastError = null;
                break;
            } catch (error) {
                shipment = null;
                packages = [];

                if (isTrackingIdDuplicateKeyError(error)) {
                    lastError = error;
                    continue;
                }

                lastError = null;

                // Defensive: any non-tracking E11000 that escapes (i.e. a
                // duplicate-key error on a unique index that the contacts
                // service did not already translate to a typed error) must
                // surface as a stable, mappable shipment error. Without this,
                // it would fall through to the controller's generic
                // shipment_operation_failed bucket.
                if (isDuplicateKeyError(error)) {
                    throw new Error('shipment_contact_persistence_conflict');
                }

                throw error;
            }
        }

        if (lastError) {
            throw new Error('shipment_tracking_generation_failed');
        }
    } finally {
        await session.endSession();
    }

    if (!shipment) {
        throw new Error('shipment_operation_failed');
    }

    return { shipment, packages };
}

function classifyLabelState({ packages, activeLabels, packageCount }) {
    if (!activeLabels.length) {
        return 'none';
    }

    const packageIdSet = new Set(packages.map((pkg) => String(pkg._id)));
    const activeIdSet = new Set(activeLabels.map((label) => String(label.shipment_package_id)));
    const allCovered = packageIdSet.size === activeIdSet.size
        && [...packageIdSet].every((id) => activeIdSet.has(id));

    if (allCovered && activeLabels.length === packageCount) {
        return 'full';
    }

    return 'partial';
}

function makeShipmentStorageKey({ trackingId, version }) {
    return `shipments/${trackingId}/v${version}/${trackingId}-shipment.pdf`;
}

function makeShipmentPreviewStorageKey({ trackingId, version }) {
    return `shipments/${trackingId}/v${version}/${trackingId}-preview.png`;
}

async function resolveExistingShipmentLabelPreviewUrl({ trackingId, version }) {
    const previewStorageKey = makeShipmentPreviewStorageKey({ trackingId, version });
    const previewExists = await labelStorageAdapter.objectExists(previewStorageKey);

    if (!previewExists) {
        return null;
    }

    return labelStorageAdapter.getObjectUrl(previewStorageKey);
}

function extractHeadBlock(html) {
    const headStart = html.indexOf('<head>');
    const headEnd = html.indexOf('</head>');

    if (headStart === -1 || headEnd === -1 || headEnd <= headStart) {
        throw new Error('shipment_label_template_failed');
    }

    return html.slice(headStart, headEnd + '</head>'.length);
}

function extractLabelWrapper(html) {
    const wrapperStart = html.indexOf('<div class="label-wrapper">');
    const bodyEnd = html.indexOf('</body>');

    if (wrapperStart === -1 || bodyEnd === -1 || bodyEnd <= wrapperStart) {
        throw new Error('shipment_label_template_failed');
    }

    const wrapper = html.slice(wrapperStart, bodyEnd).trim();
    if (!wrapper.startsWith('<div class="label-wrapper">')) {
        throw new Error('shipment_label_template_failed');
    }

    return wrapper;
}

function buildMultiPageLabelHtml(pageHtmlList) {
    if (!Array.isArray(pageHtmlList) || pageHtmlList.length === 0) {
        throw new Error('shipment_label_template_failed');
    }

    const headBlock = extractHeadBlock(pageHtmlList[0]);
    const wrappers = pageHtmlList.map(extractLabelWrapper);

    const pageBreakCss = `
<style>
@page {
    size: 100mm 150mm;
    margin: 0;
}
html, body {
    margin: 0 !important;
    padding: 0 !important;
    background: #fff !important;
}
body {
    display: block !important;
    min-height: auto !important;
}
.label-wrapper {
    width: 100mm !important;
    height: 150mm !important;
    min-height: 150mm !important;
    margin: 0 !important;
    page-break-after: always;
    break-after: page;
}
.label-wrapper:last-of-type {
    page-break-after: auto;
    break-after: auto;
}
</style>`;

    const combinedHead = headBlock.replace('</head>', `${pageBreakCss}\n</head>`);

    return `<!DOCTYPE html>
<html lang="ar">
${combinedHead}
<body>
${wrappers.join('\n')}
</body>
</html>`;
}

async function cleanupUploadedFiles(keys) {
    for (const key of keys) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            try {
                await labelStorageAdapter.deleteObject(key);
                break;
            } catch (err) {
                if (attempt === 3) {
                    console.error('label_cleanup_failed', { key, error: err.message });
                } else {
                    await new Promise((r) => setTimeout(r, 200 * attempt));
                }
            }
        }
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientStorageError(error) {
    const code = String(error?.code || '').toUpperCase();
    const name = String(error?.name || '').toUpperCase();
    const status = Number(error?.$metadata?.httpStatusCode || error?.statusCode || error?.status || 0);

    if ([408, 425, 429, 500, 502, 503, 504].includes(status)) {
        return true;
    }

    if (
        code === 'ETIMEDOUT'
        || code === 'ECONNRESET'
        || code === 'ECONNREFUSED'
        || code === 'EPIPE'
        || code === 'ENETDOWN'
        || code === 'ENETUNREACH'
        || code === 'EAI_AGAIN'
        || code === 'SLOWDOWN'
        || name === 'TIMEOUTERROR'
    ) {
        return true;
    }

    const message = String(error?.message || '').toLowerCase();
    return message.includes('timeout') || message.includes('temporar') || message.includes('throttl');
}

async function withStorageRetry(operation) {
    let lastError;

    for (let attempt = 1; attempt <= STORAGE_MAX_ATTEMPTS; attempt += 1) {
        try {
            return await operation();
        } catch (error) {
            lastError = error;

            if (attempt >= STORAGE_MAX_ATTEMPTS || !isTransientStorageError(error)) {
                throw error;
            }

            const backoffMs = STORAGE_RETRY_BASE_MS * (2 ** (attempt - 1));
            await sleep(backoffMs);
        }
    }

    throw lastError;
}

async function generateLabels(shipmentId, { regenerate = false, generated_by, package_indices } = {}) {
    const errorId = `LBL-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    if (!mongoose.isValidObjectId(generated_by)) {
        throw new Error('shipment_created_by_invalid');
    }

    if (package_indices !== undefined) {
        throw new Error('shipment_labels_package_indices_not_supported');
    }

    console.log('[LABEL_GEN_START]', {
        errorId,
        shipmentId,
        regenerate,
    });

    const lockOwner = `labels:${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
    const lockAcquired = await labelLockRepository.acquireLock(shipmentId, lockOwner, LOCK_TTL_MS);
    let nextLockExtendAt = Date.now() + LOCK_EXTEND_INTERVAL_MS;

    if (!lockAcquired) {
        throw new Error('shipment_labels_generation_in_progress');
    }

    const uploadedKeys = [];
    let cleanupExecuted = false;

    try {
        console.log('[LABEL_STEP]', { errorId, step: 'lock_acquired' });

        const shipment = await shipmentsRepository.findById(shipmentId);
        if (!shipment) {
            throw new Error('shipment_labels_not_found');
        }

        const packages = await shipmentPackagesRepository.findByShipmentId(shipmentId);

        if (!packages.length) {
            throw new Error('shipment_labels_not_found');
        }

        if (Number(shipment.package_count) !== packages.length) {
            throw new Error('shipment_label_package_count_mismatch');
        }

        console.log('[LABEL_STEP]', {
            errorId,
            step: 'shipment_validated',
            package_count: packages.length,
            version_allocated_next: true,
        });

        const activeLabels = await shipmentLabelsRepository.findActiveByShipmentId(shipmentId);
        const state = classifyLabelState({
            packages,
            activeLabels,
            packageCount: Number(shipment.package_count),
        });

        if (!regenerate && state === 'full') {
            const shipmentLabelPreviewUrl = await resolveExistingShipmentLabelPreviewUrl({
                trackingId: shipment.tracking_id,
                version: activeLabels[0].version,
            });

            return {
                shipment,
                version: activeLabels[0].version,
                labels: activeLabels,
                shipment_label_url: activeLabels[0].label_url,
                shipment_label_preview_url: shipmentLabelPreviewUrl,
            };
        }

        if (!regenerate && state === 'partial') {
            throw new Error('shipment_labels_partial_state');
        }

        console.log('[LABEL_STEP]', { errorId, step: 'version_allocate_start' });
        const version = await shipmentLabelsRepository.allocateNextVersion(shipmentId);
        console.log('[LABEL_STEP]', { errorId, step: 'version_allocated', version });
        const [fromCity, toCity] = await Promise.all([
            destinationsRepository.findById(shipment.from_city_id),
            destinationsRepository.findById(shipment.to_city_id),
        ]);

        const resolvedNames = {
            from_city_name: fromCity?.name_ar || fromCity?.name || String(shipment.from_city_id),
            to_city_name: toCity?.name_ar || toCity?.name || String(shipment.to_city_id),
        };

        const labelPages = [];
        const packageRowsMeta = [];

        // Generate barcode and QR once per shipment — tracking_id is the same for all packages.
        let barcodeSvg;
        try {
            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'barcode_generate' });
            barcodeSvg = generateCode128Svg(shipment.tracking_id);
        } catch (error) {
            console.error('[LABEL_BARCODE_FAILED]', {
                errorId,
                shipment_tracking_id: shipment.tracking_id,
                error: error.message,
            });
            throw new Error('shipment_label_barcode_failed');
        }

        let qrSvg;
        try {
            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'qrcode_generate' });
            qrSvg = generateQrCodeSvg(shipment.tracking_id);
        } catch (error) {
            console.error('[LABEL_QRCODE_FAILED]', {
                errorId,
                shipment_tracking_id: shipment.tracking_id,
                error: error.message,
            });
            throw new Error('shipment_label_qrcode_failed');
        }

        const t0BuildHtml = Date.now();
        // Build one label page per package, then render all pages into one shipment PDF.
        for (const shipmentPackage of packages) {
            if (Date.now() >= nextLockExtendAt) {
                const extended = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
                if (!extended) {
                    throw new Error('shipment_labels_lock_lost');
                }
                nextLockExtendAt = Date.now() + LOCK_EXTEND_INTERVAL_MS;
            }

            const templateData = buildShipmentLabelTemplateData({
                shipment,
                shipmentPackage,
                resolvedNames,
            });

            console.log('[LABEL_STEP]', { errorId, step: 'template_data_ready' });

            let labelHtml;
            try {
                labelHtml = await buildShipmentLabelHtml({ templateData, barcodeSvg, qrSvg });
            } catch (error) {
                console.error('[LABEL_TEMPLATE_BUILD_FAILED]', {
                    errorId,
                    package_tracking_id: shipmentPackage.package_tracking_id,
                    error: error.message,
                });
                throw new Error('shipment_label_template_failed');
            }

            labelPages.push(labelHtml);
            packageRowsMeta.push({
                shipment_package_id: shipmentPackage._id,
                package_tracking_id: shipmentPackage.package_tracking_id,
                package_index: shipmentPackage.package_index,
            });
        }
        console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'build_html_done', durationMs: Date.now() - t0BuildHtml });

        if (Date.now() >= nextLockExtendAt) {
            const extended = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!extended) {
                throw new Error('shipment_labels_lock_lost');
            }
            nextLockExtendAt = Date.now() + LOCK_EXTEND_INTERVAL_MS;
        }

        let multiPageHtml;
        try {
            multiPageHtml = buildMultiPageLabelHtml(labelPages);
        } catch (error) {
            console.error('[LABEL_MULTIPAGE_BUILD_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                error: error.message,
            });
            throw new Error('shipment_label_template_failed');
        }

        let shipmentPdfBuffer;
        let shipmentPreviewBuffer = null;
        try {
            const lockExtendedBeforeRender = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedBeforeRender) {
                throw new Error('shipment_labels_lock_lost');
            }

            console.log('[LABEL_STEP]', {
                errorId,
                step: 'render_pdf_multipage',
                pages: labelPages.length,
            });
            const t0Render = Date.now();
            const renderedArtifacts = await renderShipmentLabel(multiPageHtml, {
                timeoutMs: Number(process.env.SHIPMENT_LABEL_RENDER_TIMEOUT_MS || 15000),
            });
            shipmentPdfBuffer = renderedArtifacts.pdfBuffer;
            shipmentPreviewBuffer = renderedArtifacts.previewBuffer || null;
            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'render_done', durationMs: Date.now() - t0Render });

            const lockExtendedAfterRender = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedAfterRender) {
                throw new Error('shipment_labels_lock_lost');
            }
        } catch (error) {
            if (error.message === 'shipment_label_render_timeout') {
                console.error('[LABEL_RENDER_TIMEOUT]', {
                    errorId,
                    shipment_id: shipmentId,
                    timeout_ms: Number(process.env.SHIPMENT_LABEL_RENDER_TIMEOUT_MS || 15000),
                });
                throw error;
            }

            console.error('[LABEL_RENDER_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                error: error.message,
            });
            throw new Error('shipment_label_template_failed');
        }

        const storageKey = makeShipmentStorageKey({
            trackingId: shipment.tracking_id,
            version,
        });
        const previewStorageKey = makeShipmentPreviewStorageKey({
            trackingId: shipment.tracking_id,
            version,
        });

        let stored;
        let storedPreview = null;
        try {
            const lockExtendedBeforeUpload = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedBeforeUpload) {
                throw new Error('shipment_labels_lock_lost');
            }

            console.log('[LABEL_STEP]', {
                errorId,
                step: 'storage_upload',
                storage_key: storageKey,
            });
            const t0Upload = Date.now();
            stored = await withStorageRetry(() => labelStorageAdapter.putPdf(shipmentPdfBuffer, storageKey));

            if (shipmentPreviewBuffer) {
                try {
                    storedPreview = await withStorageRetry(() => labelStorageAdapter.putPreview(shipmentPreviewBuffer, previewStorageKey));
                    uploadedKeys.push(previewStorageKey);
                } catch (previewError) {
                    console.error('[LABEL_PREVIEW_STORAGE_FAILED]', {
                        errorId,
                        storage_key: previewStorageKey,
                        error: previewError.message,
                    });
                    storedPreview = null;
                }
            }

            console.log('[LABEL_STEP]', { errorId, shipmentId, step: 'upload_done', durationMs: Date.now() - t0Upload });
        } catch (error) {
            console.error('[LABEL_STORAGE_FAILED]', {
                errorId,
                storage_key: storageKey,
                error: error.message,
            });
            throw new Error('shipment_label_storage_failed');
        }

        uploadedKeys.push(storageKey);

        const generatedAt = new Date();
        const labelRows = packageRowsMeta.map((pkg) => ({
            shipment_id: shipment._id,
            shipment_package_id: pkg.shipment_package_id,
            package_tracking_id: pkg.package_tracking_id,
            package_index: pkg.package_index,
            label_type: 'shipment_package_label',
            format: 'pdf',
            version,
            is_active: true,
            storage_key: stored.storage_key,
            label_url: stored.label_url,
            generated_by,
            generated_at: generatedAt,
        }));

        const session = await mongoose.startSession();
        try {
            const lockExtendedBeforeDb = await labelLockRepository.extendLock(shipmentId, lockOwner, LOCK_TTL_MS);
            if (!lockExtendedBeforeDb) {
                throw new Error('shipment_labels_lock_lost');
            }

            const stillOwned = await labelLockRepository.assertLockOwned(shipmentId, lockOwner);
            if (!stillOwned) {
                throw new Error('shipment_labels_lock_lost');
            }

            console.log('[LABEL_STEP]', { errorId, step: 'db_persist_start', label_count: labelRows.length });
            await session.withTransaction(async () => {
                await shipmentLabelsRepository.deactivateActiveByShipmentId(shipmentId, { session });
                await shipmentLabelsRepository.insertManyForVersion(labelRows, { session });

                const persistedCount = await shipmentLabelsRepository.countByShipmentIdAndVersion(shipmentId, version, { session });
                if (persistedCount !== Number(shipment.package_count)) {
                    throw new Error('shipment_label_package_count_mismatch');
                }
            });
            console.log('[LABEL_STEP]', { errorId, step: 'db_persist_complete', version });
        } catch (error) {
            console.error('[LABEL_METADATA_PERSIST_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                version,
                error: error.message,
            });
            if (!cleanupExecuted) {
                await cleanupUploadedFiles(uploadedKeys);
                cleanupExecuted = true;
                uploadedKeys.length = 0;
            }
            if (
                error.message === 'shipment_label_generation_failed'
                || error.message === 'shipment_labels_lock_lost'
                || error.message === 'shipment_labels_generation_in_progress'
            ) {
                throw error;
            }

            console.error('shipment_label_metadata_persist_failed', {
                shipment_id: shipmentId,
                version,
                error: error.message,
            });
            console.error('[LABEL_GEN_ERROR]', {
                shipmentId,
                stage: 'db',
                error: error.message,
                stack: error.stack,
            });
            throw new Error(`shipment_label_generation_failed:${error.message || 'unknown'}`);
        } finally {
            await session.endSession();
        }

        const labels = await shipmentLabelsRepository.findByShipmentIdAndVersion(shipmentId, version);

        return {
            shipment,
            version,
            labels,
            shipment_label_url: labels[0]?.label_url,
            shipment_label_preview_url: storedPreview?.preview_url || null,
        };
    } catch (error) {
        if (!cleanupExecuted && uploadedKeys.length > 0) {
            await cleanupUploadedFiles(uploadedKeys);
            cleanupExecuted = true;
            uploadedKeys.length = 0;
        }

        // Known error codes that are actionable — pass through as-is
        const knownErrorCodes = new Set([
            'shipment_created_by_invalid',
            'shipment_labels_generation_in_progress',
            'shipment_labels_lock_lost',
            'shipment_labels_partial_state',
            'shipment_labels_not_found',
            'shipment_label_render_timeout',
            'shipment_label_template_failed',
            'shipment_label_barcode_failed',
            'shipment_label_qrcode_failed',
            'shipment_label_storage_failed',
            'shipment_label_generation_failed',
            'shipment_label_package_count_mismatch',
            'shipment_labels_package_indices_not_supported',
        ]);

        if (
            knownErrorCodes.has(error.message)
            || String(error.message || '').startsWith('shipment_label_generation_failed:')
        ) {
            throw error;
        }

        // Unknown error: log with marker for backend diagnostics, but return safe generic code
        console.error('[LABEL_GEN_ERROR]', {
            errorId,
            shipment_id: shipmentId,
            step: 'UNKNOWN',
            error_message: error.message,
            error_stack: error.stack,
        });
        console.error('[LABEL_GEN_ERROR]', {
            shipmentId,
            stage: 'unknown',
            error: error.message,
            stack: error.stack,
        });
        throw new Error(`shipment_label_generation_failed:${error.message || 'unknown'}`);
    } finally {
        console.log('[LABEL_GEN_CLEANUP]', { errorId });
        try {
            await labelLockRepository.releaseLock(shipmentId, lockOwner);
            console.log('[LABEL_GEN_UNLOCK]', { errorId });
        } catch (releaseError) {
            console.error('[LABEL_GEN_UNLOCK_FAILED]', {
                errorId,
                shipment_id: shipmentId,
                owner: lockOwner,
                error: releaseError.message,
            });
        }
    }
}

async function attachCityNames(shipment) {
    const [fromCity, toCity] = await Promise.all([
        destinationsRepository.findById(shipment.from_city_id),
        destinationsRepository.findById(shipment.to_city_id),
    ]);

    shipment.from_city_name = fromCity?.name ?? null;
    shipment.from_city_name_ar = fromCity?.name_ar ?? null;
    shipment.to_city_name = toCity?.name ?? null;
    shipment.to_city_name_ar = toCity?.name_ar ?? null;

    return shipment;
}

async function getShipmentById(id) {
    const shipment = await shipmentsRepository.findById(id);

    if (!shipment) {
        return null;
    }

    const [packages] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
    ]);

    return { shipment, packages };
}

async function getShipmentByTrackingId(tracking_id, options = {}) {
    const shipment = await shipmentsRepository.findByTrackingId(tracking_id);

    if (!shipment) {
        return null;
    }

    const [packages, , holder_display_name] = await Promise.all([
        shipmentPackagesRepository.findByShipmentId(shipment._id),
        attachCityNames(shipment),
        resolveHolderDisplayName(shipment.current_holder, options.locale),
    ]);

    return { shipment, packages, holder_display_name };
}

// Resolve a safe, user-facing display name for the shipment's current holder
// without leaking any internal identifiers. Returns undefined when the
// underlying record is missing or has no usable name; callers should omit
// `display_name` from the response in that case.
async function resolveHolderDisplayName(holder, locale) {
    if (!holder) return undefined;

    const type = String(holder.holder_type || '');
    try {
        if (type === 'account' && holder.account_id) {
            const account = await accountsRepository.findById(holder.account_id);
            return account?.name || undefined;
        }
        if ((type === 'location' || type === 'branch') && holder.location_id) {
            const location = await locationsRepository.findById(holder.location_id);
            if (!location) return undefined;
            if (locale === 'ar' && location.name_ar) {
                return location.name_ar;
            }
            return location.name || undefined;
        }
        if ((type === 'driver' || type === 'user') && holder.user_id) {
            const user = await usersRepository.findById(holder.user_id);
            if (!user) return undefined;
            const fullName = [user.first_name, user.last_name]
                .filter(Boolean)
                .map((part) => String(part).trim())
                .filter(Boolean)
                .join(' ');
            return fullName || undefined;
        }
    } catch (_) {
        // Holder lookups must never break the read path. Fall through to omit.
        return undefined;
    }

    return undefined;
}

function requireAssignableShipment(shipment) {
    if (!shipment) {
        throw new Error('shipment_not_found');
    }

    if (!shipment.current_status || !shipment.current_holder) {
        throw new Error('shipment_lifecycle_field_missing');
    }
}

function requireControllingAccountMatch(shipment, account) {
    const holderAccountId = shipment.current_holder?.account_id ? String(shipment.current_holder.account_id) : null;

    if (!account?._id || !holderAccountId || holderAccountId !== String(account._id)) {
        throw new Error('shipment_holder_account_mismatch');
    }

    return holderAccountId;
}

// Receive-at-location (Phase 6) controlling-account resolution.
//
// Default rule: current holder driver's account must equal active account.
//
// Narrow claim exception: an unrelated active operator/logistics account may
// take first ownership of a network + request_pickup shipment when the package
// is currently with a driver. This supports the real-world flow where a
// customer-side driver delivers the package to a logistics/operator facility
// that was not previously linked to the shipment.
function resolveReceiveAtLocationControllingAccount(shipment, account) {
    const activeAccountId = account?._id ? String(account._id) : null;
    const holderAccountId = shipment.current_holder?.account_id ? String(shipment.current_holder.account_id) : null;

    if (activeAccountId && holderAccountId && holderAccountId === activeAccountId) {
        return holderAccountId;
    }

    const accountType = account?.account_type ? String(account.account_type) : '';
    const isClaimEligibleAccount = accountType === 'operator' || accountType === 'logistics';
    const isClaimEligibleShipment =
        String(shipment.fulfillment_type) === 'network'
        && String(shipment.handover_method) === 'request_pickup'
        && shipment.current_status === 'in_transit'
        && shipment.current_holder?.holder_type === 'driver';

    if (activeAccountId && isClaimEligibleAccount && isClaimEligibleShipment) {
        return activeAccountId;
    }

    throw new Error('shipment_holder_account_mismatch');
}

// Pickup-from-sender (Phase 5) controlling-account resolution.
//
// Default rule: active account must equal current holder's account.
//
// Narrow exception: customer-created network + request_pickup shipments are
// fulfilled by the configured fulfillment account (operator/Shanoo by default).
// In that case the active fulfillment account may take custody from the
// customer holder. Custody transitions to the fulfillment account.
function resolvePickupFromSenderControllingAccount(shipment, account) {
    const activeAccountId = account?._id ? String(account._id) : null;
    const holderAccountId = shipment.current_holder?.account_id
        ? String(shipment.current_holder.account_id)
        : null;

    if (activeAccountId && holderAccountId && holderAccountId === activeAccountId) {
        return holderAccountId;
    }

    const isRequestPickupException =
        shipment.fulfillment_type === 'network'
        && shipment.handover_method === 'request_pickup'
        && shipment.current_status === 'created'
        && shipment.current_holder?.holder_type === 'account'
        && holderAccountId
        && shipment.owner_account_id
        && holderAccountId === String(shipment.owner_account_id)
        && shipment.fulfillment_account_id
        && activeAccountId
        && activeAccountId === String(shipment.fulfillment_account_id);

    if (isRequestPickupException) {
        return String(shipment.fulfillment_account_id);
    }

    throw new Error('shipment_holder_account_mismatch');
}

async function assignShipment(shipmentId, { driver_user_id, assignment_type, assigned_by, account }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (TERMINAL_ASSIGNMENT_STATUSES.has(shipment.current_status)) {
        throw new Error('shipment_terminal_not_assignable');
    }

    const controllingAccountId = requireControllingAccountMatch(shipment, account);

    const driverMembership = await userRolesRepository.findUserRole({
        user_id: driver_user_id,
        account_id: controllingAccountId,
        role: 'driver',
    });

    if (!driverMembership) {
        throw new Error('shipment_assignment_driver_invalid');
    }

    if (
        shipment.current_holder.holder_type === 'driver'
        && String(shipment.current_holder.user_id || '') !== String(driver_user_id)
    ) {
        throw new Error('shipment_driver_holder_mismatch');
    }

    const updatedShipment = await shipmentsRepository.updateShipmentAssignment(shipmentId, {
        driver_user_id,
        account_id: controllingAccountId,
        assignment_type,
        assigned_by,
        assigned_at: new Date(),
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function unassignShipment(shipmentId, { account }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);
    requireControllingAccountMatch(shipment, account);

    const updatedShipment = await shipmentsRepository.updateShipmentAssignment(shipmentId, null);

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function listShipments({
    fulfillment_account_id,
    current_status,
    tracking_id,
    fulfillment_type,
    owner_account_id,
    operator_account_id,
    current_holder_type,
    current_holder_account_id,
    current_holder_location_id,
    current_holder_user_id,
    from_city_id,
    to_city_id,
    has_active_assignment,
    status_reason_code,
    page,
    limit,
}) {
    const parsedPage = Number(page) > 0 ? Number(page) : 1;
    const parsedLimit = Number(limit) > 0 ? Number(limit) : 20;
    const parsedHasActiveAssignment = has_active_assignment === undefined
        ? undefined
        : String(has_active_assignment) === 'true';

    const { items, total } = await shipmentsRepository.listShipments({
        filters: {
            fulfillment_account_id,
            current_status,
            tracking_id,
            fulfillment_type,
            owner_account_id,
            operator_account_id,
            current_holder_type,
            current_holder_account_id,
            current_holder_location_id,
            current_holder_user_id,
            from_city_id,
            to_city_id,
            has_active_assignment: parsedHasActiveAssignment,
            status_reason_code,
        },
        limit: parsedLimit,
        skip: (parsedPage - 1) * parsedLimit,
    });

    return {
        items,
        pagination: {
            page: parsedPage,
            limit: parsedLimit,
            total,
            total_pages: Math.ceil(total / parsedLimit) || 1,
        },
    };
}

async function pickupFromSender(shipmentId, { to_holder_type, to_location_id, to_user_id, confirmation_method, override_reason, account, initiated_by_user_id }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (shipment.current_status !== 'created') {
        throw new Error('shipment_pickup_from_sender_not_in_created_status');
    }

    const controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);

    if (!confirmation_method) {
        throw new Error('shipment_pickup_from_sender_confirmation_method_required');
    }

    if (confirmation_method === 'manual_override' && !override_reason) {
        throw new Error('shipment_pickup_from_sender_override_reason_required');
    }

    let newCurrentHolder;

    if (to_holder_type === 'location') {
        const location = await locationsService.getLocationById(to_location_id);

        if (!location) {
            throw new Error('shipment_pickup_from_sender_location_not_found');
        }

        if (!location.is_active) {
            throw new Error('shipment_pickup_from_sender_location_inactive');
        }

        const locationAccountId = String(location.account_id);
        if (locationAccountId !== String(controllingAccountId)) {
            throw new Error('shipment_pickup_from_sender_location_account_mismatch');
        }

        newCurrentHolder = {
            holder_type: 'location',
            account_id: controllingAccountId,
            location_id: to_location_id,
            user_id: null,
            acquired_at: new Date(),
        };
    } else if (to_holder_type === 'driver') {
        const driverMembership = await userRolesRepository.findUserRole({
            user_id: to_user_id,
            account_id: controllingAccountId,
            role: 'driver',
        });

        if (!driverMembership || !driverMembership.is_active) {
            throw new Error('shipment_pickup_from_sender_driver_not_found');
        }

        newCurrentHolder = {
            holder_type: 'driver',
            account_id: controllingAccountId,
            location_id: null,
            user_id: to_user_id,
            acquired_at: new Date(),
        };
    }

    const now = new Date();

    const updatedShipment = await shipmentsRepository.updateShipmentCustodyTransfer(shipmentId, {
        current_status: 'in_transit',
        current_holder: newCurrentHolder,
        last_transfer_at: now,
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const sequenceNo = await shipmentTransferLogsRepository.getNextSequenceNo(shipmentId);

    await shipmentTransferLogsRepository.createTransferLog({
        shipment_id: shipmentId,
        sequence_no: sequenceNo,
        action: 'pickup_from_sender',
        from_holder: shipment.current_holder,
        to_holder: newCurrentHolder,
        status_before: 'created',
        status_after: 'in_transit',
        initiated_by_user_id,
        confirmation_method,
        override_reason: override_reason || null,
        occurred_at: now,
        confirmed_at: now,
    });

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function receiveAtLocation(shipmentId, { to_location_id, confirmation_method, override_reason, account, initiated_by_user_id }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (shipment.current_status !== 'in_transit') {
        throw new Error('shipment_receive_at_location_not_in_transit');
    }

    if (shipment.current_holder.holder_type !== 'driver') {
        throw new Error('shipment_receive_at_location_holder_not_driver');
    }

    const controllingAccountId = resolveReceiveAtLocationControllingAccount(shipment, account);

    if (!confirmation_method) {
        throw new Error('shipment_receive_at_location_confirmation_method_required');
    }

    if (confirmation_method === 'manual_override' && !override_reason) {
        throw new Error('shipment_receive_at_location_override_reason_required');
    }

    const location = await locationsService.getLocationById(to_location_id);

    if (!location) {
        throw new Error('shipment_receive_at_location_location_not_found');
    }

    if (!location.is_active) {
        throw new Error('shipment_receive_at_location_location_inactive');
    }

    const locationAccountId = String(location.account_id);
    if (locationAccountId !== String(controllingAccountId)) {
        throw new Error('shipment_receive_at_location_location_account_mismatch');
    }

    const newCurrentHolder = {
        holder_type: 'location',
        account_id: controllingAccountId,
        location_id: to_location_id,
        user_id: null,
        acquired_at: new Date(),
    };

    const now = new Date();

    const updatedShipment = await shipmentsRepository.updateShipmentCustodyTransfer(shipmentId, {
        current_status: 'in_transit',
        current_holder: newCurrentHolder,
        last_transfer_at: now,
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const sequenceNo = await shipmentTransferLogsRepository.getNextSequenceNo(shipmentId);

    await shipmentTransferLogsRepository.createTransferLog({
        shipment_id: shipmentId,
        sequence_no: sequenceNo,
        action: 'receive_at_location',
        from_holder: shipment.current_holder,
        to_holder: newCurrentHolder,
        status_before: 'in_transit',
        status_after: 'in_transit',
        initiated_by_user_id,
        confirmation_method,
        override_reason: override_reason || null,
        occurred_at: now,
        confirmed_at: now,
    });

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function handoverToAccount(shipmentId, { to_account_id, confirmation_method, override_reason, account, initiated_by_user_id }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (shipment.current_status !== 'in_transit') {
        throw new Error('shipment_handover_to_account_not_in_transit');
    }

    if (shipment.current_holder.holder_type !== 'location') {
        throw new Error('shipment_handover_to_account_holder_not_location');
    }

    const controllingAccountId = requireControllingAccountMatch(shipment, account);

    if (!confirmation_method) {
        throw new Error('shipment_handover_to_account_confirmation_method_required');
    }

    if (confirmation_method === 'manual_override' && !override_reason) {
        throw new Error('shipment_handover_to_account_override_reason_required');
    }

    const receiverAccount = await accountsService.getAccountById(to_account_id);

    if (!receiverAccount) {
        throw new Error('shipment_handover_to_account_receiver_not_found');
    }

    if (!receiverAccount.is_active) {
        throw new Error('shipment_handover_to_account_receiver_inactive');
    }

    if (String(receiverAccount._id) === String(controllingAccountId)) {
        throw new Error('shipment_handover_to_account_receiver_same_as_holder');
    }

    const linkedAccountIds = [
        shipment.owner_account_id,
        shipment.operator_account_id,
        shipment.fulfillment_account_id,
    ]
        .filter(Boolean)
        .map(String);

    if (!linkedAccountIds.includes(String(receiverAccount._id))) {
        throw new Error('shipment_handover_to_account_receiver_not_linked');
    }

    const newCurrentHolder = {
        holder_type: 'account',
        account_id: to_account_id,
        location_id: null,
        user_id: null,
        acquired_at: new Date(),
    };

    const now = new Date();

    const updatedShipment = await shipmentsRepository.updateShipmentCustodyTransfer(shipmentId, {
        current_status: 'in_transit',
        current_holder: newCurrentHolder,
        last_transfer_at: now,
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const sequenceNo = await shipmentTransferLogsRepository.getNextSequenceNo(shipmentId);

    await shipmentTransferLogsRepository.createTransferLog({
        shipment_id: shipmentId,
        sequence_no: sequenceNo,
        action: 'handover_to_account',
        from_holder: shipment.current_holder,
        to_holder: newCurrentHolder,
        status_before: 'in_transit',
        status_after: 'in_transit',
        initiated_by_user_id,
        confirmation_method,
        override_reason: override_reason || null,
        occurred_at: now,
        confirmed_at: now,
    });

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function dispatchToDriver(shipmentId, { to_user_id, confirmation_method, override_reason, account, initiated_by_user_id }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (shipment.current_status !== 'in_transit') {
        throw new Error('shipment_dispatch_to_driver_not_in_in_transit_status');
    }

    if (shipment.current_holder.holder_type !== 'location') {
        throw new Error('shipment_dispatch_to_driver_holder_not_location');
    }

    const controllingAccountId = requireControllingAccountMatch(shipment, account);

    if (!confirmation_method) {
        throw new Error('shipment_dispatch_to_driver_confirmation_method_required');
    }

    if (confirmation_method === 'manual_override' && !override_reason) {
        throw new Error('shipment_dispatch_to_driver_override_reason_required');
    }

    const driverMembership = await userRolesRepository.findUserRole({
        user_id: to_user_id,
        account_id: controllingAccountId,
        role: 'driver',
    });

    if (!driverMembership || !driverMembership.is_active) {
        throw new Error('shipment_dispatch_to_driver_driver_not_found');
    }

    const newCurrentHolder = {
        holder_type: 'driver',
        account_id: controllingAccountId,
        location_id: null,
        user_id: to_user_id,
        acquired_at: new Date(),
    };

    const now = new Date();

    const updatedShipment = await shipmentsRepository.updateShipmentCustodyTransfer(shipmentId, {
        current_status: 'in_transit',
        current_holder: newCurrentHolder,
        last_transfer_at: now,
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const sequenceNo = await shipmentTransferLogsRepository.getNextSequenceNo(shipmentId);

    await shipmentTransferLogsRepository.createTransferLog({
        shipment_id: shipmentId,
        sequence_no: sequenceNo,
        action: 'dispatch_to_driver',
        from_holder: shipment.current_holder,
        to_holder: newCurrentHolder,
        status_before: 'in_transit',
        status_after: 'in_transit',
        initiated_by_user_id,
        confirmation_method,
        override_reason: override_reason || null,
        occurred_at: now,
        confirmed_at: now,
    });

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

async function deliverToRecipient(shipmentId, { confirmation_method, proof_ref, override_reason, account, initiated_by_user_id }) {
    const shipment = await shipmentsRepository.findById(shipmentId);

    requireAssignableShipment(shipment);

    if (shipment.delivery_type !== 'to_address') {
        throw new Error('shipment_deliver_to_recipient_delivery_type_not_to_address');
    }

    if (shipment.current_status !== 'in_transit') {
        throw new Error('shipment_deliver_to_recipient_not_in_in_transit_status');
    }

    if (shipment.current_holder.holder_type !== 'driver') {
        throw new Error('shipment_deliver_to_recipient_holder_not_driver');
    }

    requireControllingAccountMatch(shipment, account);

    const effectiveConfirmationMethod = confirmation_method || 'scan';

    if (effectiveConfirmationMethod === 'manual_override' && !override_reason) {
        throw new Error('shipment_deliver_to_recipient_override_reason_required');
    }

    const now = new Date();

    const newCurrentHolder = {
        holder_type: 'recipient',
        account_id: null,
        location_id: null,
        user_id: null,
        acquired_at: now,
    };

    const updatedShipment = await shipmentsRepository.updateShipmentCustodyTransfer(shipmentId, {
        current_status: 'delivered',
        current_holder: newCurrentHolder,
        last_transfer_at: now,
    });

    if (!updatedShipment) {
        throw new Error('shipment_not_found');
    }

    const sequenceNo = await shipmentTransferLogsRepository.getNextSequenceNo(shipmentId);

    await shipmentTransferLogsRepository.createTransferLog({
        shipment_id: shipmentId,
        sequence_no: sequenceNo,
        action: 'deliver_to_recipient',
        from_holder: shipment.current_holder,
        to_holder: newCurrentHolder,
        status_before: 'in_transit',
        status_after: 'delivered',
        initiated_by_user_id,
        confirmation_method: effectiveConfirmationMethod,
        proof_ref: proof_ref || null,
        override_reason: override_reason || null,
        occurred_at: now,
        confirmed_at: now,
    });

    const packages = await shipmentPackagesRepository.findByShipmentId(updatedShipment._id);

    return { shipment: updatedShipment, packages };
}

// Scanner action resolver. Decides whether the scanner-result endpoint
// (GET /shipments/by-tracking/:tracking_id/scanner-result) should return an
// action result instead of a Shipment View. Eligibility reuses the existing
// service-level authority (resolvePickupFromSenderControllingAccount) so
// scanner preflight cannot drift from the confirm endpoint. Preflight is
// also actor-aware: an action is only returned when the current scanner
// actor (req.user + req.userRoles) can actually execute it. Failures here
// mean "no scanner action"; the confirm endpoint remains the final
// authority and revalidates lifecycle, custody, account context, driver
// membership, and payload on submit.
function hasActiveDriverRoleInAccount(userRoles, userId, accountId) {
    if (!Array.isArray(userRoles) || !userId || !accountId) {
        return false;
    }

    const userIdStr = String(userId);
    const accountIdStr = String(accountId);

    return userRoles.some((ur) => {
        if (!ur || ur.role !== 'driver') {
            return false;
        }
        if (ur.is_active !== true) {
            return false;
        }
        if (ur.is_deleted === true) {
            return false;
        }
        const ownerId = ur.user_id?._id ? String(ur.user_id._id) : (ur.user_id ? String(ur.user_id) : null);
        if (ownerId && ownerId !== userIdStr) {
            return false;
        }
        const ownerAccountId = ur.account_id?._id
            ? String(ur.account_id._id)
            : (ur.account_id ? String(ur.account_id) : null);
        return ownerAccountId === accountIdStr;
    });
}

function resolvePickupFromSenderActionEligibility(shipment, context) {
    if (!shipment) {
        return false;
    }

    const account = context?.account;
    const user = context?.user;
    const userRoles = context?.userRoles;

    if (!account || !account._id) {
        return false;
    }

    if (!user || !user.user_id) {
        return false;
    }

    if (shipment.current_status !== 'created') {
        return false;
    }

    let controllingAccountId;
    try {
        controllingAccountId = resolvePickupFromSenderControllingAccount(shipment, account);
    } catch (error) {
        return false;
    }

    return hasActiveDriverRoleInAccount(userRoles, user.user_id, controllingAccountId);
}

function resolveScannerAction(result, context) {
    if (!result || !result.shipment) {
        return null;
    }

    const { shipment } = result;

    if (resolvePickupFromSenderActionEligibility(shipment, context)) {
        return {
            key: 'shipment.pickup_from_sender',
            screen: 'confirm',
            method: 'POST',
            endpoint: `/shipments/${shipment._id}/pickup-from-sender`,
            confirmation_type: 'hold',
        };
    }

    return null;
}

module.exports = {
    createShipment,
    generateLabels,
    getShipmentById,
    getShipmentByTrackingId,
    assignShipment,
    unassignShipment,
    listShipments,
    pickupFromSender,
    receiveAtLocation,
    handoverToAccount,
    dispatchToDriver,
    deliverToRecipient,
    resolveScannerAction,
};
