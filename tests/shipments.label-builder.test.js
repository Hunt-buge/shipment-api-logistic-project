const {
    buildShipmentLabelHtml,
    renderOptionalBlocks,
} = require('../src/modules/shipments/label/builders/buildShipmentLabelHtml');

// A logistics shipment with COD on, no recipient company name, no
// partner shape — the simplest fixture for direct-builder tests of
// token replacement and footer rendering. Direct-builder tests pass an
// explicit `blocks` map because the renderer is dumb: visibility is
// the data layer's job, and tests must not rely on renderer fallbacks.
const DIRECT_BUILDER_LOGISTICS_BLOCKS = Object.freeze({
    sender_logistics: { visible: true },
    sender_customer: { visible: false },
    recipient_company: { visible: false },
    recipient_person: { visible: true },
    partner: { visible: false },
    cod: { visible: true },
    handover: { visible: true },
});

describe('buildShipmentLabelHtml', () => {
    it('replaces explicit placeholders with template data', async () => {
        const html = await buildShipmentLabelHtml({
            templateData: {
                destination_badge_text: 'DAMASCUS',
                shipment_tracking_display: '1722 1749 7848',
                shipment_date_text: 'DATE: 01-12-2026',
                handover_method_text: 'طلب مندوب',
                sender: { name: 'Sender Name', phone: '0931111111' },
                recipient: {
                    name: 'Recipient Name',
                    phone: '0932222222',
                    city: 'City Name',
                    area: 'Area Name',
                    address_details: 'Address Details',
                },
                route: { to_city_name: 'TO CITY', from_city_name: 'FROM CITY' },
                delivery: { type: 'collection_location', method_text: 'Pickup Location', cod_amount_text: '12 USD' },
                package_count_display: '1 / 2',
                media: { qr_src: 'data:image/png;base64,abc', barcode_src: 'data:image/png;base64,def' },
                blocks: DIRECT_BUILDER_LOGISTICS_BLOCKS,
            },
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(html).toContain('DAMASCUS');
        expect(html).toContain('Recipient Name');
        expect(html).toContain('Sender Name');
        expect(html).toContain('TO CITY');
        expect(html).toContain('FROM CITY');
        expect(html).toContain('Pickup Location');
        expect(html).toContain('طلب مندوب');
        expect(html).toContain('1 / 2');
        expect(html).toContain('12 USD');
        expect(html).not.toContain('{{tracking_id}}');
        expect(html).not.toContain('{{handover_method_text}}');
        expect(html).not.toContain('{{recipient_name}}');
        expect(html).toContain('<svg class="barcode-svg"></svg>');
        expect(html).toContain('<svg class="qr-code-svg"></svg>');
    });

    it('renders handover method value in the existing footer row between slogan and date', async () => {
        const html = await buildShipmentLabelHtml({
            templateData: {
                destination_badge_text: 'DAMASCUS',
                shipment_tracking_display: '1722 1749 7848',
                shipment_date_text: 'DATE: 01-12-2026',
                handover_method_text: 'إيداع في الفرع',
                sender: { name: 'Sender Name', phone: '0931111111' },
                recipient: {
                    name: 'Recipient Name',
                    phone: '0932222222',
                    city: 'City Name',
                    area: 'Area Name',
                    address_details: 'Address Details',
                },
                route: { to_city_name: 'TO CITY', from_city_name: 'FROM CITY' },
                delivery: { type: 'collection_location', method_text: 'Pickup Location', cod_amount_text: '12 USD' },
                package_count_display: '1 / 2',
                media: { qr_src: 'data:image/png;base64,abc', barcode_src: 'data:image/png;base64,def' },
                blocks: DIRECT_BUILDER_LOGISTICS_BLOCKS,
            },
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(html).toContain('<div class="label-footer">');
        expect(html).toContain('<span class="slogan-text">شحن آمن ... وصول سريع</span>');
        expect(html).toContain('<span class="handover-method-text">إيداع في الفرع</span>');
        expect(html).toContain('<span class="date-badge-text">DATE: 01-12-2026</span>');
        expect(html.indexOf('شحن آمن ... وصول سريع')).toBeLessThan(html.indexOf('إيداع في الفرع'));
        expect(html.indexOf('إيداع في الفرع')).toBeLessThan(html.indexOf('DATE: 01-12-2026'));
    });
});

describe('renderOptionalBlocks (optional-block contract)', () => {
    it('keeps a block visible (and strips the marker comments) when visibility is unspecified', () => {
        const html = '<p>before</p><!-- optional:cod --><div class="cod">12 USD</div><!-- /optional:cod --><p>after</p>';

        expect(renderOptionalBlocks(html, undefined)).toBe(
            '<p>before</p><div class="cod">12 USD</div><p>after</p>'
        );
        expect(renderOptionalBlocks(html, {})).toBe(
            '<p>before</p><div class="cod">12 USD</div><p>after</p>'
        );
    });

    it('keeps a block visible when visible is explicitly true', () => {
        const html = '<!-- optional:cod --><div class="cod">12 USD</div><!-- /optional:cod -->';

        expect(renderOptionalBlocks(html, { cod: { visible: true } })).toBe(
            '<div class="cod">12 USD</div>'
        );
    });

    it('removes a block (markers + content) ONLY when visible is explicitly false', () => {
        const html = '<p>before</p><!-- optional:cod --><div class="cod">12 USD</div><!-- /optional:cod --><p>after</p>';

        const result = renderOptionalBlocks(html, { cod: { visible: false } });

        expect(result).toBe('<p>before</p><p>after</p>');
        expect(result).not.toContain('cod');
        expect(result).not.toContain('12 USD');
        expect(result).not.toContain('optional:cod');
    });

    it('treats non-boolean visible values as visible (only literal false hides)', () => {
        const html = '<!-- optional:cod --><span>X</span><!-- /optional:cod -->';

        expect(renderOptionalBlocks(html, { cod: { visible: 'no' } })).toContain('<span>X</span>');
        expect(renderOptionalBlocks(html, { cod: { visible: null } })).toContain('<span>X</span>');
        expect(renderOptionalBlocks(html, { cod: { visible: 0 } })).toContain('<span>X</span>');
    });

    it('handles independent blocks side-by-side', () => {
        const html = [
            '<!-- optional:cod -->cod-content<!-- /optional:cod -->',
            '<!-- optional:partner -->partner-content<!-- /optional:partner -->',
        ].join('|');

        const onlyPartnerHidden = renderOptionalBlocks(html, {
            cod: { visible: true },
            partner: { visible: false },
        });

        expect(onlyPartnerHidden).toContain('cod-content');
        expect(onlyPartnerHidden).not.toContain('partner-content');
        expect(onlyPartnerHidden).not.toContain('optional:partner');
    });

    it('leaves an empty optional block (dormant placeholder) producing no rendered content', () => {
        const html = 'A<!-- optional:partner --><!-- /optional:partner -->B';

        // Default visible -> markers stripped, body is empty. Net effect:
        // the placeholder contributes nothing visible to the rendered HTML.
        expect(renderOptionalBlocks(html)).toBe('AB');
    });
});

describe('buildShipmentLabelHtml — optional-block integration', () => {
    function buildBaselineTemplateData(overrides = {}) {
        const { blocks: blocksOverride, ...rest } = overrides;
        return {
            destination_badge_text: 'DAMASCUS',
            shipment_tracking_display: '1722 1749 7848',
            shipment_date_text: 'DATE: 01-12-2026',
            handover_method_text: 'طلب مندوب',
            sender: { name: 'Sender Name', phone: '0931111111' },
            recipient: {
                name: 'Recipient Name',
                phone: '0932222222',
                city: 'City Name',
                area: 'Area Name',
                address_details: 'Address Details',
            },
            route: { to_city_name: 'TO CITY', from_city_name: 'FROM CITY' },
            delivery: { type: 'collection_location', method_text: 'Pickup Location', cod_amount_text: '12 USD' },
            package_count_display: '1 / 2',
            media: { qr_src: 'data:image/png;base64,abc', barcode_src: 'data:image/png;base64,def' },
            // Direct-builder fixtures must declare every conditional
            // block explicitly. Default = a logistics shipment with
            // COD on and no partner / recipient-company shape.
            blocks: { ...DIRECT_BUILDER_LOGISTICS_BLOCKS, ...(blocksOverride || {}) },
            ...rest,
        };
    }

    it('renders the COD block when blocks.cod.visible is true', async () => {
        const html = await buildShipmentLabelHtml({
            templateData: buildBaselineTemplateData({
                blocks: { cod: { visible: true } },
            }),
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(html).toContain('<div class="cod-block">');
        expect(html).toContain('الدفع عند الاستلام');
        expect(html).toContain('12 USD');
        expect(html).toContain('<div class="small-vertical-divider"></div>');
        // Marker comments must never reach the rendered output.
        expect(html).not.toContain('optional:cod');
        expect(html).not.toContain('optional:partner');
    });

    it('clears the COD content (label, amount, icon) when blocks.cod.visible is false but preserves the layout slot', async () => {
        const html = await buildShipmentLabelHtml({
            templateData: buildBaselineTemplateData({
                blocks: { cod: { visible: false } },
            }),
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        // The COD inner content is gone — no Arabic label, no amount,
        // no COD icon path.
        expect(html).not.toContain('الدفع عند الاستلام');
        expect(html).not.toContain('12 USD');
        // ...but the layout containers stay in the DOM so the
        // package-qty block keeps its position and the vertical
        // divider stays at the row's center (the visual is "as if
        // there is COD but its half is empty").
        expect(html).toContain('<div class="cod-block">');
        expect(html).toContain('<div class="small-vertical-divider"></div>');
        expect(html).toContain('<div class="package-qty-block">');
        expect(html).toContain('<div class="package-cod-row">');
        // No marker leakage.
        expect(html).not.toContain('optional:cod');
    });

    it('still replaces flat tokens, barcode SVG, and QR SVG even when COD is hidden', async () => {
        const html = await buildShipmentLabelHtml({
            templateData: buildBaselineTemplateData({
                blocks: { cod: { visible: false } },
            }),
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        // Tracking, package count, route, sender/recipient still resolve.
        expect(html).toContain('1722 1749 7848');
        expect(html).toContain('1 / 2');
        expect(html).toContain('TO CITY');
        expect(html).toContain('FROM CITY');
        expect(html).toContain('Sender Name');
        expect(html).toContain('Recipient Name');
        // Barcode and QR SVG replacement still works.
        expect(html).toContain('<svg class="barcode-svg"></svg>');
        expect(html).toContain('<svg class="qr-code-svg"></svg>');
        // No raw placeholders leak.
        expect(html).not.toContain('{{tracking_id}}');
        expect(html).not.toContain('{{cod_amount_text}}');
    });
});

// =====================================================================
// Phase 2 — product-condition rendered-HTML tests.
// =====================================================================
//
// These tests drive `buildShipmentLabelHtml` through the same Phase 2
// `templateData` shape that `buildShipmentLabelTemplateData` produces
// (origin variant + recipient company + partner line + COD visibility
// + package count). They cover the rendered HTML, not just the data
// layer, so any regression that hides the wrong block — or worse,
// renders both sender variants at once — fails here.

const {
    buildShipmentLabelTemplateData,
} = require('../src/modules/shipments/label/helpers/labelTemplateData');

function buildPhase2Shipment(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439101',
        tracking_id: '172217497848',
        created_at: '2026-12-01T12:00:00.000Z',
        package_count: 1,
        sender: { name: 'Sender Name', phone: '0931111111' },
        recipient: { name: 'Recipient Name', phone: '0932222222' },
        area: 'Area Name',
        address: 'Address Details',
        delivery_type: 'to_address',
        is_cod: false,
        cod_amount: 0,
        ...overrides,
    };
}

async function buildPhase2Html({
    shipment = buildPhase2Shipment(),
    shipmentPackage = { package_index: 1, package_tracking_id: '172217497848-01' },
    resolvedNames = { from_city_name: 'HAMA', to_city_name: 'DAMASCUS' },
    routingRefs,
    originAccount,
} = {}) {
    const templateData = buildShipmentLabelTemplateData({
        shipment,
        shipmentPackage,
        resolvedNames,
        routingRefs,
        originAccount,
    });
    const html = await buildShipmentLabelHtml({
        templateData,
        barcodeSvg: '<svg class="barcode-svg"></svg>',
        qrSvg: '<svg class="qr-code-svg"></svg>',
    });
    return { templateData, html };
}

describe('buildShipmentLabelHtml Phase 2 — origin variant rendered HTML', () => {
    it('logistics-origin renders the legacy sender layout (name + phone) and never the customer 4-line block', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                sender: { name: 'Logistics Sender', phone: '0931111111', company_name: 'IGNORED COMPANY' },
            }),
            originAccount: { account_type: 'logistics' },
        });
        expect(html).toContain('Logistics Sender');
        expect(html).toContain('0931 111 111');
        // Logistics origin must not surface `sender.company_name` —
        // even when present on the data, the customer block is hidden
        // and the company string is dropped before token replacement.
        expect(html).not.toContain('IGNORED COMPANY');
        // No marker comments leak.
        expect(html).not.toContain('optional:sender_logistics');
        expect(html).not.toContain('optional:sender_customer');
    });

    it('customer-origin renders sender company, origin city, contact name, and contact phone', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                sender: { name: 'Origin Contact', phone: '0935551234', company_name: 'Customer Co' },
            }),
            resolvedNames: { from_city_name: 'HAMA', to_city_name: 'DAMASCUS' },
            originAccount: { account_type: 'customer' },
        });

        // All four customer-origin sender lines appear, in the
        // documented order (company → origin city → contact name →
        // formatted phone).
        expect(html).toContain('Customer Co');
        expect(html).toContain('HAMA');
        expect(html).toContain('Origin Contact');
        expect(html).toContain('0935 551 234');

        // The logistics-origin block is hidden so its `{{sender_name}}`
        // / `{{sender_phone}}` placeholders never reach the rendered
        // sender section twice. The customer block lives in
        // `.party-primary` / `.party-location` / `.party-contact` /
        // `.party-phone` spans under the existing `المرسل` role label.
        const senderSection = html.split('<div class="sender-section">')[1].split('</div>')[0];
        expect(senderSection).toContain('Customer Co');
        expect(senderSection).toContain('Origin Contact');
        // No raw placeholders leak.
        expect(html).not.toContain('{{sender_company_name}}');
        expect(html).not.toContain('{{sender_name}}');
    });
});

describe('buildShipmentLabelHtml Phase 2 — recipient company rendered HTML', () => {
    it('renders the company name as the primary recipient line above the recipient name and phone', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                recipient: { name: 'Recipient Name', phone: '0932222222', company_name: 'Recipient Inc' },
            }),
        });

        expect(html).toContain('Recipient Inc');
        expect(html).toContain('Recipient Name');
        expect(html).toContain('0932 222 222');
        // Order check: company line precedes recipient name in the
        // recipient-section markup.
        expect(html.indexOf('Recipient Inc')).toBeLessThan(html.indexOf('Recipient Name'));
        // No raw placeholders leak.
        expect(html).not.toContain('{{recipient_company_name}}');
    });

    it('omits the recipient company line entirely when company_name is absent (legacy layout)', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                recipient: { name: 'Recipient Name', phone: '0932222222' },
            }),
        });

        expect(html).toContain('Recipient Name');
        expect(html).not.toContain('optional:recipient_company');
        expect(html).not.toContain('optional:recipient_person');
        // No empty company-line markup left behind — when no company,
        // the mutual-exclusion pair hides the `recipient_company`
        // block entirely (so the `party-primary` line for the company
        // never reaches the rendered HTML) and the `recipient_person`
        // block renders `recipient.name` as the primary line.
        expect(html).not.toMatch(/<span class="party-primary">\s*<\/span>\s*<span class="party-primary">Recipient Name<\/span>/);
    });
});

describe('buildShipmentLabelHtml Phase 2 — partner / hop rendered HTML', () => {
    const HOP_ACCOUNT_A = '507f1f77bcf86cd799439811';
    const PARTNER_ID = '507f1f77bcf86cd799439711';

    it('renders the first route-chain hop account name under the route section when route_chain has a resolved hop', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            }),
            routingRefs: {
                collection_location: null,
                partner: { id: PARTNER_ID, name: 'Should Not Win' },
                route_chain_accounts: new Map([[HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'First Hop Logistics' }]]),
            },
        });

        expect(html).toContain('partner-line-row');
        expect(html).toContain('First Hop Logistics');
        // Route-chain hop wins over local partner name when both exist.
        expect(html).not.toContain('Should Not Win');
        // Partner line sits under the route-qr-row in document order.
        expect(html.indexOf('route-qr-row')).toBeLessThan(html.indexOf('First Hop Logistics'));
        expect(html).not.toContain('optional:partner');
    });

    it('renders the local partner name under the route section when route_chain is empty', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({ partner_id: PARTNER_ID }),
            routingRefs: {
                collection_location: null,
                partner: { id: PARTNER_ID, name: 'Local Partner Co' },
                route_chain_accounts: new Map(),
            },
        });

        expect(html).toContain('partner-line-row');
        expect(html).toContain('Local Partner Co');
    });

    it('omits the partner line entirely for private fleet (no partner_id, no route_chain)', async () => {
        const { html } = await buildPhase2Html();
        // Check for the actual HTML tag, not the bare class name string
        // (the inlined <style> block carries the class selectors and
        // those would match a bare `partner-line-row` substring even
        // when no partner markup is rendered).
        expect(html).not.toContain('<div class="partner-line-row">');
        expect(html).not.toContain('class="partner-line-text"');
        expect(html).not.toContain('optional:partner');
    });

    it('omits the partner line entirely for collection-location-only paths with no partner shape', async () => {
        const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439622';
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                collection_location_id: PICKUP_LOCATION_ID,
                delivery_type: 'collection_location',
            }),
            routingRefs: {
                collection_location: { id: PICKUP_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                partner: null,
                route_chain_accounts: new Map(),
            },
        });

        expect(html).not.toContain('<div class="partner-line-row">');
        expect(html).not.toContain('class="partner-line-text"');
    });
});

describe('buildShipmentLabelHtml Phase 2 — COD visibility rendered HTML', () => {
    it('renders the full COD section when shipment.is_cod is true', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({ is_cod: true, cod_amount: 12 }),
        });
        expect(html).toContain('<div class="cod-block">');
        expect(html).toContain('الدفع عند الاستلام');
        expect(html).toContain('12 USD');
        // The leading divider sits inside the optional region so it
        // also renders.
        expect(html).toContain('<div class="small-vertical-divider"></div>');
    });

    it('clears the COD content (label, amount, icon) when is_cod is false but keeps the layout slot for the package row', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({ is_cod: false, cod_amount: 0 }),
        });

        // The inner COD content is gone — no Arabic label, no amount.
        expect(html).not.toContain('الدفع عند الاستلام');
        expect(html).not.toContain('0 USD');
        // The layout containers stay in the DOM so the package-qty
        // block stays anchored to its row half and the vertical
        // divider stays at the center (visual reads "as if COD
        // exists, but its half is empty").
        expect(html).toContain('<div class="cod-block">');
        expect(html).toContain('<div class="small-vertical-divider"></div>');
        expect(html).toContain('<div class="package-qty-block">');
        // No marker leakage.
        expect(html).not.toContain('optional:cod');
    });
});

describe('buildShipmentLabelHtml Phase 2 — package count rendered HTML', () => {
    it('renders just "1" for single-package shipments (drops the page/total form)', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({ package_count: 1 }),
            shipmentPackage: { package_index: 1, package_tracking_id: '172217497848-01' },
        });

        // Locate the package-qty-block info-value cell and assert its
        // exact text is "1" (not "1 / 1").
        const packageBlockMatch = html.match(/<div class="package-qty-block">[\s\S]*?<\/div>\s*<\/div>/);
        expect(packageBlockMatch).not.toBeNull();
        const packageBlock = packageBlockMatch[0];
        expect(packageBlock).toContain('<span class="info-value">1</span>');
        expect(packageBlock).not.toContain('1 / 1');
    });

    it('renders "<index> / <total>" for multi-package shipments', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({ package_count: 4 }),
            shipmentPackage: { package_index: 2, package_tracking_id: '172217497848-02' },
        });

        const packageBlockMatch = html.match(/<div class="package-qty-block">[\s\S]*?<\/div>\s*<\/div>/);
        expect(packageBlockMatch).not.toBeNull();
        expect(packageBlockMatch[0]).toContain('<span class="info-value">2 / 4</span>');
    });
});

describe('buildShipmentLabelHtml Phase 2 — QR / barcode / tracking / phone preserved', () => {
    it('still produces the tracking display, QR SVG, barcode SVG, and formatted phones in Phase 2 mode', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                sender: { name: 'Sender Name', phone: '+963938888408', company_name: 'Customer Co' },
                recipient: { name: 'Recipient Name', phone: '0931234567', company_name: 'Recipient Inc' },
                is_cod: true,
                cod_amount: 5,
            }),
            originAccount: { account_type: 'customer' },
        });

        // Tracking display unchanged (1722 1749 7848 from the existing
        // formatter).
        expect(html).toContain('1722 1749 7848');
        // SVG markers from buildShipmentLabelHtml's barcode/QR swap.
        expect(html).toContain('<svg class="barcode-svg"></svg>');
        expect(html).toContain('<svg class="qr-code-svg"></svg>');
        // Phone display formatter applied to both sender and recipient.
        expect(html).toContain('0938 888 408');
        expect(html).toContain('0931 234 567');
        // Raw Syrian wire values never reach the rendered HTML.
        expect(html).not.toContain('+963938888408');
        expect(html).not.toContain('0931234567');
    });
});

describe('buildShipmentLabelHtml — rendered HTML never leaks planning vocabulary', () => {
    // Guardrail. Runtime label code (template, builder, data helper)
    // must describe current behavior in plain language; planning
    // vocabulary like "Phase 1", "Phase 2", "slice", "temporary", or
    // "legacy" must never reach the rendered label artifact, even via
    // comment leakage. If this test starts failing, the offender is
    // almost certainly an HTML comment in `shipment-label.html` or a
    // token value carrying planning copy.
    const FORBIDDEN_PLANNING_PHRASES = ['Phase 1', 'Phase 2', 'slice', 'temporary', 'legacy'];

    it('does not contain any planning vocabulary for a logistics shipment with all conditional blocks visible', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                is_cod: true,
                cod_amount: 12,
                package_count: 4,
                recipient: { name: 'Recipient Name', phone: '0932222222', company_name: 'Recipient Inc' },
                partner_id: '507f1f77bcf86cd799439777',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: '507f1f77bcf86cd799439888', status: 'pending' }] },
            }),
            shipmentPackage: { package_index: 2, package_tracking_id: '172217497848-02' },
            routingRefs: {
                collection_location: null,
                partner: { id: '507f1f77bcf86cd799439777', name: 'Local Partner' },
                route_chain_accounts: new Map([
                    ['507f1f77bcf86cd799439888', { id: '507f1f77bcf86cd799439888', name: 'First Hop Logistics' }],
                ]),
            },
            originAccount: { account_type: 'logistics' },
        });

        for (const phrase of FORBIDDEN_PLANNING_PHRASES) {
            expect(html).not.toContain(phrase);
        }
    });

    it('does not contain any planning vocabulary for a customer-origin shipment with all conditional blocks hidden', async () => {
        const { html } = await buildPhase2Html({
            shipment: buildPhase2Shipment({
                is_cod: false,
                package_count: 1,
                sender: { name: 'Origin Contact', phone: '0935551234', company_name: 'Customer Co' },
                recipient: { name: 'Recipient Name', phone: '0932222222' },
            }),
            originAccount: { account_type: 'customer' },
        });

        for (const phrase of FORBIDDEN_PLANNING_PHRASES) {
            expect(html).not.toContain(phrase);
        }
    });
});
