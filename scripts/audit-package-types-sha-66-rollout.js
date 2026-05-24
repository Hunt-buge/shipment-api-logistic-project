require('dotenv').config();
const mongoose = require('mongoose');

// Read-only SHA-66 rollout audit. Lists package_types rows missing the
// new contract fields (`key`, `name_plural`, `name_plural_ar`) so the
// operator can drive the manual PATCH backfill via PATCH
// /package-types/:id before customers see proper count-aware cargo copy.
//
// This script does NOT mutate package_types. Filling key / plural for
// existing rows is intentionally manual: package_type `name` is admin-
// curated (often Arabic, often customer-specific wording), so an
// auto-derived key would risk collisions and an auto-derived
// `name_plural_ar` would be linguistically unsafe (Arabic broken plurals
// cannot be generated from the singular). See
// docs/deployment/runbooks/sha-66-package-types-rollout.md.

function buildAuditReport(packageTypes) {
    const rows = Array.isArray(packageTypes) ? packageTypes : [];
    const missingKey = [];
    const missingPlural = [];
    const missingPluralAr = [];

    for (const pt of rows) {
        if (!pt) continue;
        const id = pt._id ? String(pt._id) : '(no _id)';
        const summary = {
            id,
            name: pt.name ?? null,
            name_ar: pt.name_ar ?? null,
            is_active: Boolean(pt.is_active),
        };
        if (!pt.key) missingKey.push(summary);
        if (!pt.name_plural) missingPlural.push(summary);
        if (!pt.name_plural_ar) missingPluralAr.push(summary);
    }

    return {
        total: rows.length,
        missing_key: missingKey,
        missing_name_plural: missingPlural,
        missing_name_plural_ar: missingPluralAr,
    };
}

function formatReport(report, logger = console) {
    logger.log(`[sha-66 package-types audit] total package_types rows: ${report.total}`);
    logger.log(`[sha-66 package-types audit] missing key            : ${report.missing_key.length}`);
    logger.log(`[sha-66 package-types audit] missing name_plural    : ${report.missing_name_plural.length}`);
    logger.log(`[sha-66 package-types audit] missing name_plural_ar : ${report.missing_name_plural_ar.length}`);

    if (report.missing_key.length === 0 && report.missing_name_plural.length === 0 && report.missing_name_plural_ar.length === 0) {
        logger.log('[sha-66 package-types audit] all rows satisfy the SHA-66 contract');
        return;
    }

    logger.log('');
    logger.log('Backfill each row below via PATCH /package-types/:id (operator-admin).');
    logger.log('Until each row carries `key` and `name_plural`, the shipment detail view');
    logger.log('emits package_type:null and falls back to backend-owned generic cargo copy.');
    logger.log('See docs/deployment/runbooks/sha-66-package-types-rollout.md.');

    if (report.missing_key.length > 0) {
        logger.log('');
        logger.log('Rows missing `key`:');
        for (const row of report.missing_key) {
            logger.log(`  - id=${row.id} name=${JSON.stringify(row.name)} name_ar=${JSON.stringify(row.name_ar)} is_active=${row.is_active}`);
        }
    }
    if (report.missing_name_plural.length > 0) {
        logger.log('');
        logger.log('Rows missing `name_plural`:');
        for (const row of report.missing_name_plural) {
            logger.log(`  - id=${row.id} name=${JSON.stringify(row.name)} is_active=${row.is_active}`);
        }
    }
    if (report.missing_name_plural_ar.length > 0) {
        logger.log('');
        logger.log('Rows missing `name_plural_ar`:');
        for (const row of report.missing_name_plural_ar) {
            logger.log(`  - id=${row.id} name=${JSON.stringify(row.name)} name_ar=${JSON.stringify(row.name_ar)} is_active=${row.is_active}`);
        }
    }
}

// Pure runner. `model` must expose `find(query).lean()` returning the
// raw documents. Read-only — never calls update / save. Returns the
// audit report so tests/callers can inspect the structured result.
async function runAudit({ model, logger = console } = {}) {
    if (!model) {
        throw new Error('runAudit requires a model');
    }

    const rows = await model.find({}).lean();
    const report = buildAuditReport(rows);
    formatReport(report, logger);
    return report;
}

if (require.main === module) {
    (async () => {
        const mongoUri = process.env.MONGO_URI;
        if (!mongoUri) {
            console.error('MONGO_URI is required to audit package types');
            process.exit(1);
        }

        try {
            await mongoose.connect(mongoUri);
            const PackageTypesModel = require('../src/modules/package_types/package_types.model');
            await runAudit({ model: PackageTypesModel });
        } catch (error) {
            console.error(`Failed to audit package types: ${error.message}`);
            process.exitCode = 1;
        } finally {
            await mongoose.disconnect();
        }
    })();
}

module.exports = {
    buildAuditReport,
    formatReport,
    runAudit,
};
