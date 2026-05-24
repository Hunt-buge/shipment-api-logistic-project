// SHA-66 rollout artifact: read-only audit script that lists package_types
// rows missing the new contract fields (key, name_plural, name_plural_ar).
// The pure helpers are exercised with injected fixtures so no real database
// is needed.

const {
    buildAuditReport,
    runAudit,
} = require('../scripts/audit-package-types-sha-66-rollout');

const silentLogger = { log: jest.fn() };

describe('audit-package-types-sha-66-rollout — buildAuditReport', () => {
    it('reports zero missing rows when every package type satisfies the SHA-66 contract', () => {
        const report = buildAuditReport([
            { _id: 'pt1', key: 'box', name: 'Box', name_ar: 'صندوق', name_plural: 'Boxes', name_plural_ar: 'صناديق', is_active: true },
            { _id: 'pt2', key: 'envelope', name: 'Envelope', name_ar: 'مظروف', name_plural: 'Envelopes', name_plural_ar: 'مظاريف', is_active: true },
        ]);

        expect(report.total).toBe(2);
        expect(report.missing_key).toEqual([]);
        expect(report.missing_name_plural).toEqual([]);
        expect(report.missing_name_plural_ar).toEqual([]);
    });

    it('separately lists rows missing key, name_plural, and name_plural_ar', () => {
        const report = buildAuditReport([
            // Pre-SHA-66 row: nothing filled in yet.
            { _id: 'pt1', name: 'Box', name_ar: 'صندوق', is_active: true },
            // Has key + name_plural but no Arabic plural.
            { _id: 'pt2', key: 'pallet', name: 'Pallet', name_plural: 'Pallets', is_active: true },
            // Fully populated — must not appear in any bucket.
            { _id: 'pt3', key: 'envelope', name: 'Envelope', name_ar: 'مظروف', name_plural: 'Envelopes', name_plural_ar: 'مظاريف', is_active: true },
        ]);

        expect(report.total).toBe(3);
        expect(report.missing_key.map((r) => r.id)).toEqual(['pt1']);
        expect(report.missing_name_plural.map((r) => r.id)).toEqual(['pt1']);
        expect(report.missing_name_plural_ar.map((r) => r.id)).toEqual(['pt1', 'pt2']);
    });

    it('treats empty-string contract fields as missing — partial backfill must still surface', () => {
        const report = buildAuditReport([
            { _id: 'pt1', key: '', name: 'Box', name_plural: '', name_plural_ar: '', is_active: true },
        ]);

        expect(report.missing_key.map((r) => r.id)).toEqual(['pt1']);
        expect(report.missing_name_plural.map((r) => r.id)).toEqual(['pt1']);
        expect(report.missing_name_plural_ar.map((r) => r.id)).toEqual(['pt1']);
    });

    it('tolerates null / undefined input safely', () => {
        expect(buildAuditReport(null)).toEqual({
            total: 0,
            missing_key: [],
            missing_name_plural: [],
            missing_name_plural_ar: [],
        });
        expect(buildAuditReport(undefined)).toEqual({
            total: 0,
            missing_key: [],
            missing_name_plural: [],
            missing_name_plural_ar: [],
        });
    });

    it('captures the surface fields the operator needs to identify each row', () => {
        const report = buildAuditReport([
            { _id: 'pt1', name: 'Box', name_ar: 'صندوق', is_active: false },
        ]);

        expect(report.missing_key[0]).toEqual({
            id: 'pt1',
            name: 'Box',
            name_ar: 'صندوق',
            is_active: false,
        });
    });
});

describe('audit-package-types-sha-66-rollout — runAudit', () => {
    function buildModel(rows) {
        return {
            find: jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue(rows),
            }),
        };
    }

    it('returns the structured audit report without mutating the model', async () => {
        const model = buildModel([
            { _id: 'pt1', name: 'Box', is_active: true },
            { _id: 'pt2', key: 'envelope', name: 'Envelope', name_plural: 'Envelopes', name_plural_ar: 'مظاريف', is_active: true },
        ]);

        const report = await runAudit({ model, logger: silentLogger });

        expect(report.total).toBe(2);
        expect(report.missing_key.map((r) => r.id)).toEqual(['pt1']);
        expect(report.missing_name_plural.map((r) => r.id)).toEqual(['pt1']);
        expect(report.missing_name_plural_ar.map((r) => r.id)).toEqual(['pt1']);
        expect(model.find).toHaveBeenCalledWith({});
    });

    it('throws when no model is supplied — fails closed before touching any database', async () => {
        await expect(runAudit({ logger: silentLogger })).rejects.toThrow('runAudit requires a model');
    });
});
