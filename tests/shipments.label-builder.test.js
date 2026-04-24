const { buildShipmentLabelHtml } = require('../src/modules/shipments/label/builders/buildShipmentLabelHtml');

describe('buildShipmentLabelHtml', () => {
    it('replaces explicit placeholders with template data', async () => {
        const html = await buildShipmentLabelHtml({
            templateData: {
                destination_badge_text: 'DAMASCUS',
                shipment_tracking_display: '1722 1749 7848',
                shipment_date_text: 'DATE: 01-12-2026',
                sender: { name: 'Sender Name', phone: '0931111111' },
                recipient: {
                    name: 'Recipient Name',
                    phone: '0932222222',
                    city: 'City Name',
                    area: 'Area Name',
                    address_details: 'Address Details',
                },
                route: { to_city_name: 'TO CITY', from_city_name: 'FROM CITY' },
                delivery: { type: 'pickup_location', method_text: 'Pickup Location', cod_amount_text: '12 USD' },
                package_count_display: '1 / 2',
                media: { qr_src: 'data:image/png;base64,abc', barcode_src: 'data:image/png;base64,def' },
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
        expect(html).toContain('1 / 2');
        expect(html).toContain('12 USD');
        expect(html).not.toContain('{{tracking_id}}');
        expect(html).not.toContain('{{recipient_name}}');
        expect(html).toContain('<svg class="barcode-svg"></svg>');
        expect(html).toContain('<svg class="qr-code-svg"></svg>');
    });
});
