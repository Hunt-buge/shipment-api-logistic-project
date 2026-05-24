const mongoose = require('mongoose');
const shipmentsRepository = require('./shipments.repository');
const shipmentPackagesRepository = require('../shipment_packages/shipment_packages.repository');
const shipmentLabelsRepository = require('../shipment_labels/shipment_labels.repository');
const accountsRepository = require('../accounts/accounts.repository');
const destinationsRepository = require('../destinations/destinations.repository');
const labelLockRepository = require('./label/locks/shipment_label_lock.repository');
const { isDuplicateKeyError } = require('../../utils/mongoErrors');
const { buildShipmentLabelTemplateData } = require('./label/helpers/labelTemplateData');
const { generateCode128Svg } = require('./label/helpers/barcode');
const { generateQrCodeSvg } = require('./label/helpers/qrcode');
const { buildShipmentLabelHtml } = require('./label/builders/buildShipmentLabelHtml');
const { renderShipmentLabel } = require('./label/renderers/renderShipmentLabel');
const labelStorageAdapter = require('./label/storage/labelStorageAdapter');

const LOCK_TTL_MS = Number(process.env.SHIPMENT_LABEL_LOCK_TTL_MS || 60000);
const LOCK_EXTEND_INTERVAL_MS = Number(process.env.SHIPMENT_LABEL_LOCK_EXTEND_INTERVAL_MS || 25000);
const STORAGE_MAX_ATTEMPTS = 3;
const STORAGE_RETRY_BASE_MS = Number(process.env.SHIPMENT_LABEL_STORAGE_RETRY_BASE_MS || 200);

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

async function hydrateShipmentLabelUrls(labels) {
    if (!Array.isArray(labels) || labels.length === 0) return [];

    return Promise.all(labels.map(async (label) => {
        const plain = label && typeof label.toObject === 'function'
            ? label.toObject()
            : { ...label };

        if (!plain.storage_key) {
            return plain;
        }

        return {
            ...plain,
            label_url: await labelStorageAdapter.getObjectUrl(plain.storage_key),
        };
    }));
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
    // Routing-ref loader lives in `shipments.service.js` and is shared with
    // the detail-view and driver-workspace assembly paths. Resolve it
    // through the public facade at call time so this module does not
    // capture a partial export during the circular require that the
    // facade triggers when it re-exports `generateLabels`.
    const { loadShipmentRoutingRefs } = require('./shipments.service');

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
            const responseLabels = await hydrateShipmentLabelUrls(activeLabels);

            return {
                shipment,
                version: activeLabels[0].version,
                labels: responseLabels,
                shipment_label_url: responseLabels[0]?.label_url || null,
                shipment_label_preview_url: shipmentLabelPreviewUrl,
            };
        }

        if (!regenerate && state === 'partial') {
            throw new Error('shipment_labels_partial_state');
        }

        console.log('[LABEL_STEP]', { errorId, step: 'version_allocate_start' });
        const version = await shipmentLabelsRepository.allocateNextVersion(shipmentId);
        console.log('[LABEL_STEP]', { errorId, step: 'version_allocated', version });
        // Load the origin account once alongside the existing route
        // refs so `buildShipmentLabelTemplateData` can decide the
        // customer-origin / logistics-origin sender layout from
        // `account.account_type` without inferring the variant from
        // display strings (e.g. sender company name). The generation
        // flow, locking, versioning, storage, response shape, QR,
        // barcode, and tracking payloads are unchanged.
        const [fromCity, toCity, routingRefs, originAccount] = await Promise.all([
            destinationsRepository.findById(shipment.from_city_id),
            destinationsRepository.findById(shipment.to_city_id),
            // Reuse the same routing-ref loader the detail view uses so
            // label template data carries current pickup/partner/route-chain
            // refs without adding a second pipeline.
            loadShipmentRoutingRefs(shipment),
            shipment.origin_account_id
                ? accountsRepository.findById(shipment.origin_account_id)
                : null,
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
                routingRefs,
                originAccount,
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
                // The unique compound index `{shipment_id, version, shipment_package_id}`
                // can reject `insertMany` with a Mongo duplicate-key error
                // when a concurrent generator races to the same version
                // slot. Translate it at the write boundary to the typed
                // `shipment_label_generation_failed` domain error so the
                // outer catch routes it through its existing typed
                // re-throw path rather than embedding raw Mongo text
                // into a `shipment_label_generation_failed:<message>`
                // wrapper.
                try {
                    await shipmentLabelsRepository.insertManyForVersion(labelRows, { session });
                } catch (insertError) {
                    if (isDuplicateKeyError(insertError)) {
                        throw new Error('shipment_label_generation_failed');
                    }
                    throw insertError;
                }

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
        const responseLabels = await hydrateShipmentLabelUrls(labels);

        return {
            shipment,
            version,
            labels: responseLabels,
            shipment_label_url: responseLabels[0]?.label_url || null,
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

module.exports = {
    generateLabels,
};
