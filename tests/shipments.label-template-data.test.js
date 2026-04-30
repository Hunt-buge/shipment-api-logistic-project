const { buildShipmentLabelTemplateData } = require('../src/modules/shipments/label/helpers/labelTemplateData');
const { buildShipmentLabelHtml } = require('../src/modules/shipments/label/builders/buildShipmentLabelHtml');

function buildShipment(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439100',
        tracking_id: '172217497848',
        created_at: '2026-12-01T12:00:00.000Z',
        package_count: 1,
        sender: { name: 'Sender Name', phone: '0931111111' },
        recipient: { name: 'Recipient Name', phone: '0932222222' },
        area: 'Area Name',
        address: 'Address Details',
        delivery_type: 'pickup_location',
        is_cod: false,
        cod_amount: 0,
        ...overrides,
    };
}

function buildTemplateData(overrides = {}) {
    return buildShipmentLabelTemplateData({
        shipment: buildShipment(overrides),
        shipmentPackage: {
            package_index: 1,
            package_tracking_id: '172217497848-01',
        },
        resolvedNames: {
            from_city_name: 'HAMA',
            to_city_name: 'DAMASCUS',
        },
    });
}

describe('buildShipmentLabelTemplateData handover method', () => {
    it('maps request_pickup to Arabic label text without rendering the raw value', async () => {
        const templateData = buildTemplateData({ handover_method: 'request_pickup' });
        const html = await buildShipmentLabelHtml({
            templateData,
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(templateData.handover_method_text).toBe('طلب مندوب');
        expect(html).toContain('طلب مندوب');
        expect(html).not.toContain('request_pickup');
    });

    it('maps drop_off to Arabic label text without rendering the raw value', async () => {
        const templateData = buildTemplateData({ handover_method: 'drop_off' });
        const html = await buildShipmentLabelHtml({
            templateData,
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(templateData.handover_method_text).toBe('إيداع في الفرع');
        expect(html).toContain('إيداع في الفرع');
        expect(html).not.toContain('drop_off');
    });

    it('renders empty handover text for missing or invalid values without breaking html generation', async () => {
        for (const handover_method of [undefined, '', 'walk_in']) {
            const templateData = buildTemplateData({ handover_method });
            const html = await buildShipmentLabelHtml({
                templateData,
                barcodeSvg: '<svg class="barcode-svg"></svg>',
                qrSvg: '<svg class="qr-code-svg"></svg>',
            });

            expect(templateData.handover_method_text).toBe('');
            expect(html).toContain('<span class="handover-method-text"></span>');
            expect(html).toContain('شحن آمن ... وصول سريع');
            expect(html).toContain('DATE: 01-12-2026');
            expect(html).not.toContain('walk_in');
            expect(html).not.toContain('{{handover_method_text}}');
        }
    });
});
