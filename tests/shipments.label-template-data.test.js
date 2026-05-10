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

function buildTemplateData(overrides = {}, { routingRefs } = {}) {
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
        routingRefs,
    });
}

const PICKUP_LOCATION_ID = '507f1f77bcf86cd799439601';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';

describe('buildShipmentLabelTemplateData phone display', () => {
    it('formats sender and recipient Syrian phone numbers (+9639… shape) as 09XX XXX XXX', () => {
        const templateData = buildTemplateData({
            sender: { name: 'Sender Name', phone: '+963938888408' },
            recipient: { name: 'Recipient Name', phone: '+963938888408' },
        });

        expect(templateData.sender.phone).toBe('0938 888 408');
        expect(templateData.recipient.phone).toBe('0938 888 408');
    });

    it('formats Syrian phone shapes 9639…, 09…, and shorthand 9… consistently', () => {
        // 9639XXXXXXXX (no leading +)
        expect(
            buildTemplateData({
                sender: { name: 'Sender', phone: '963938888408' },
            }).sender.phone
        ).toBe('0938 888 408');

        // already-local 09XXXXXXXX
        expect(
            buildTemplateData({
                recipient: { name: 'Recipient', phone: '0938888408' },
            }).recipient.phone
        ).toBe('0938 888 408');

        // 9XXXXXXXX shorthand
        expect(
            buildTemplateData({
                sender: { name: 'Sender', phone: '938888797' },
            }).sender.phone
        ).toBe('0938 888 797');
    });

    it('leaves unknown phone formats unchanged on the label', () => {
        const templateData = buildTemplateData({
            sender: { name: 'Sender', phone: '+1 555 0100' },
            recipient: { name: 'Recipient', phone: '00963938888408' },
        });

        expect(templateData.sender.phone).toBe('+1 555 0100');
        expect(templateData.recipient.phone).toBe('00963938888408');
    });

    it('renders "-" for missing/empty sender or recipient phone', () => {
        const templateData = buildTemplateData({
            sender: { name: 'Sender Name' },
            recipient: { name: 'Recipient Name', phone: '' },
        });

        expect(templateData.sender.phone).toBe('-');
        expect(templateData.recipient.phone).toBe('-');
    });

    it('renders the formatted phone text in label HTML and never the raw Syrian value', async () => {
        const templateData = buildTemplateData({
            sender: { name: 'Sender Name', phone: '+963938888408' },
            recipient: { name: 'Recipient Name', phone: '0931234567' },
        });
        const html = await buildShipmentLabelHtml({
            templateData,
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(html).toContain('0938 888 408');
        expect(html).toContain('0931 234 567');
        expect(html).not.toContain('+963938888408');
        expect(html).not.toContain('963938888408');
        expect(html).not.toContain('0931234567');
    });
});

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

describe('buildShipmentLabelTemplateData routing block', () => {
    it('emits a routing block with null refs and an empty hops array when nothing is supplied', () => {
        const templateData = buildTemplateData();

        expect(templateData.routing).toEqual({
            pickup_location_id: null,
            pickup_location: null,
            partner_id: null,
            partner: null,
            route_chain: { hops: [] },
        });
    });

    it('preserves raw pickup_location_id alongside the resolved pickup_location ref', () => {
        const templateData = buildTemplateData(
            { pickup_location_id: PICKUP_LOCATION_ID },
            {
                routingRefs: {
                    pickup_location: {
                        id: PICKUP_LOCATION_ID,
                        name: 'Damascus Branch',
                        name_ar: 'فرع دمشق',
                        destination_id: '507f1f77bcf86cd799439021',
                    },
                    partner: null,
                    route_chain_accounts: new Map(),
                },
            }
        );

        expect(templateData.routing.pickup_location_id).toBe(PICKUP_LOCATION_ID);
        expect(templateData.routing.pickup_location).toEqual({
            id: PICKUP_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
        });
    });

    it('preserves raw partner_id alongside the resolved partner ref', () => {
        const templateData = buildTemplateData(
            { partner_id: PARTNER_ID },
            {
                routingRefs: {
                    pickup_location: null,
                    partner: { id: PARTNER_ID, name: 'Damascus Express' },
                    route_chain_accounts: new Map(),
                },
            }
        );

        expect(templateData.routing.partner_id).toBe(PARTNER_ID);
        expect(templateData.routing.partner).toEqual({
            id: PARTNER_ID,
            name: 'Damascus Express',
        });
    });

    it('emits route_chain hops in order with raw account_id and resolved account ref', () => {
        const templateData = buildTemplateData(
            {
                route_chain: {
                    hops: [
                        { index: 0, account_id: HOP_ACCOUNT_A, status: 'completed' },
                        { index: 1, account_id: HOP_ACCOUNT_B, status: 'pending' },
                    ],
                },
            },
            {
                routingRefs: {
                    pickup_location: null,
                    partner: null,
                    route_chain_accounts: new Map([
                        [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Origin Logistics' }],
                        [HOP_ACCOUNT_B, { id: HOP_ACCOUNT_B, name: 'Destination Logistics' }],
                    ]),
                },
            }
        );

        expect(templateData.routing.route_chain.hops).toEqual([
            {
                index: 0,
                account_id: HOP_ACCOUNT_A,
                account: { id: HOP_ACCOUNT_A, name: 'Origin Logistics' },
                status: 'completed',
            },
            {
                index: 1,
                account_id: HOP_ACCOUNT_B,
                account: { id: HOP_ACCOUNT_B, name: 'Destination Logistics' },
                status: 'pending',
            },
        ]);
    });

    it('returns account: null (not { id, name: null }) when a hop account cannot be resolved', () => {
        const templateData = buildTemplateData(
            {
                route_chain: {
                    hops: [{ index: 0, account_id: HOP_ACCOUNT_A, status: 'pending' }],
                },
            },
            {
                routingRefs: {
                    pickup_location: null,
                    partner: null,
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, null]]),
                },
            }
        );

        const hop = templateData.routing.route_chain.hops[0];
        expect(hop.account_id).toBe(HOP_ACCOUNT_A);
        expect(hop.account).toBeNull();
    });

    it('keeps raw IDs visible when resolved refs are null but the shipment still carries routing fields', () => {
        const templateData = buildTemplateData(
            {
                pickup_location_id: PICKUP_LOCATION_ID,
                partner_id: PARTNER_ID,
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    pickup_location: null,
                    partner: null,
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, null]]),
                },
            }
        );

        expect(templateData.routing.pickup_location_id).toBe(PICKUP_LOCATION_ID);
        expect(templateData.routing.pickup_location).toBeNull();
        expect(templateData.routing.partner_id).toBe(PARTNER_ID);
        expect(templateData.routing.partner).toBeNull();
        expect(templateData.routing.route_chain.hops[0]).toEqual({
            index: 0,
            account_id: HOP_ACCOUNT_A,
            account: null,
            status: 'pending',
        });
    });

    it('does not introduce forbidden display constructs in template data', () => {
        const templateData = buildTemplateData(
            {
                pickup_location_id: PICKUP_LOCATION_ID,
                partner_id: PARTNER_ID,
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    pickup_location: { id: PICKUP_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                    partner: { id: PARTNER_ID, name: 'Local' },
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Logistics' }]]),
                },
            }
        );

        const serialized = JSON.stringify(templateData);
        expect(serialized).not.toContain('routing_partner');
        expect(serialized).not.toContain('pickup_party');
        expect(serialized).not.toContain('next_action');
        // Label data has no `context.routing` — that is the detail-view shape.
        expect(templateData).not.toHaveProperty('context');
    });

    it('does not change the printed HTML output (no new placeholders required)', async () => {
        const baseline = buildTemplateData({ handover_method: 'drop_off' });
        const withRouting = buildTemplateData(
            {
                handover_method: 'drop_off',
                pickup_location_id: PICKUP_LOCATION_ID,
                partner_id: PARTNER_ID,
                route_chain: { hops: [{ index: 0, account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    pickup_location: { id: PICKUP_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                    partner: { id: PARTNER_ID, name: 'Local' },
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Logistics' }]]),
                },
            }
        );

        const baselineHtml = await buildShipmentLabelHtml({
            templateData: baseline,
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });
        const withRoutingHtml = await buildShipmentLabelHtml({
            templateData: withRouting,
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(withRoutingHtml).toBe(baselineHtml);
        // Sanity: the routing-bearing data did NOT smuggle new placeholders
        // through the renderer either.
        expect(withRoutingHtml).not.toContain('{{routing');
        expect(withRoutingHtml).not.toContain(PICKUP_LOCATION_ID);
        expect(withRoutingHtml).not.toContain(PARTNER_ID);
        expect(withRoutingHtml).not.toContain(HOP_ACCOUNT_A);
    });
});
