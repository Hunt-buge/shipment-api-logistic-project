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
        delivery_type: 'collection_location',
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

const COLLECTION_LOCATION_ID = '507f1f77bcf86cd799439601';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const HOP_ACCOUNT_A = '507f1f77bcf86cd799439801';
const HOP_ACCOUNT_B = '507f1f77bcf86cd799439802';

describe('buildShipmentLabelTemplateData semantic blocks (Phase 1)', () => {
    it('emits sender / recipient / route blocks unchanged from current behavior', () => {
        const templateData = buildTemplateData({
            sender: { name: 'Sender Name', phone: '0931111111' },
            recipient: { name: 'Recipient Name', phone: '0932222222' },
            area: 'Area Name',
            address: 'Address Details',
        });

        expect(templateData.sender).toEqual({
            name: 'Sender Name',
            phone: '0931 111 111',
            // Phase 2 addition. Fixture does not supply
            // sender.company_name → falls back to '-' (the standard
            // label-fallback style). It is data-only when the customer
            // sender block is hidden, so it never reaches rendered HTML
            // for the default logistics-origin layout.
            company_name: '-',
        });
        expect(templateData.recipient).toEqual({
            name: 'Recipient Name',
            phone: '0932 222 222',
            city: 'DAMASCUS',
            area: 'Area Name',
            address_details: 'Address Details',
            // Phase 2 addition. Empty string when the fixture does not
            // supply recipient.company_name → the recipient_company
            // optional block stays hidden and the empty value never
            // reaches rendered HTML.
            company_name: '',
        });
        expect(templateData.route).toEqual({
            from_city_name: 'HAMA',
            to_city_name: 'DAMASCUS',
        });
    });

    it('adds package / cod / handover semantic blocks alongside the legacy flat fields', () => {
        const templateData = buildTemplateData({
            handover_method: 'request_pickup',
            is_cod: true,
            cod_amount: 12,
            package_count: 4,
        });

        // Phase 1 contract: new semantic blocks expose the same values
        // already carried by the legacy flat fields.
        expect(templateData.package).toEqual({
            index: 1,
            tracking_id: '172217497848-01',
            total: 4,
            count_display: '1 / 4',
        });
        expect(templateData.cod).toEqual({
            is_cod: true,
            amount: 12,
            amount_text: '12 USD',
        });
        expect(templateData.handover).toEqual({
            method: 'request_pickup',
            method_text: 'طلب مندوب',
        });

        // Legacy flat fields preserved exactly so the existing builder
        // token map keeps resolving without changes.
        expect(templateData.package_count_display).toBe('1 / 4');
        expect(templateData.handover_method_text).toBe('طلب مندوب');
        expect(templateData.delivery.cod_amount_text).toBe('12 USD');
    });

    it('cod block reflects is_cod=false with a 0 USD amount and Phase 2 hides the COD block', () => {
        const templateData = buildTemplateData({ is_cod: false, cod_amount: 0 });

        expect(templateData.cod).toEqual({
            is_cod: false,
            amount: 0,
            amount_text: '0 USD',
        });
        expect(templateData.delivery.cod_amount_text).toBe('0 USD');
        // Phase 2 rule: the entire COD block is omitted when is_cod is
        // false. The legacy `0 USD` amount text is preserved on the
        // data object purely so older direct-builder fixtures keep
        // working; the optional-block renderer drops the wrapping
        // region before token replacement so the string never reaches
        // the rendered HTML.
        expect(templateData.blocks.cod.visible).toBe(false);
    });

    it('emits a Phase 2 `blocks` visibility map driven by shipment data (no partner, no company, non-COD)', () => {
        const templateData = buildTemplateData();

        // Default fixture: logistics-origin (no originAccount supplied),
        // is_cod=false, no route_chain, no partner_id, no recipient
        // company name, single-package. Phase 2 visibility decisions:
        expect(templateData.blocks).toEqual({
            sender_logistics: { visible: true },
            sender_customer: { visible: false },
            recipient_company: { visible: false },
            recipient_person: { visible: true },
            partner: { visible: false },
            cod: { visible: false },
            handover: { visible: true },
        });
    });

    it('keeps tracking and phone display formatting unchanged from the existing helpers', () => {
        const templateData = buildTemplateData({
            sender: { name: 'Sender', phone: '+963938888408' },
            recipient: { name: 'Recipient', phone: '+963938888408' },
        });

        expect(templateData.shipment_tracking_id).toBe('172217497848');
        expect(templateData.shipment_tracking_display).toBe('1722 1749 7848');
        expect(templateData.sender.phone).toBe('0938 888 408');
        expect(templateData.recipient.phone).toBe('0938 888 408');
    });
});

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
            collection_location_id: null,
            collection_location: null,
            partner: null,
            route_chain: { hops: [] },
        });
        // Top-level partner_id is retired from the label routing block.
        expect(Object.prototype.hasOwnProperty.call(templateData.routing, 'partner_id')).toBe(false);
    });

    it('preserves raw collection_location_id alongside the resolved collection_location ref', () => {
        const templateData = buildTemplateData(
            { collection_location_id: COLLECTION_LOCATION_ID },
            {
                routingRefs: {
                    collection_location: {
                        id: COLLECTION_LOCATION_ID,
                        name: 'Damascus Branch',
                        name_ar: 'فرع دمشق',
                        destination_id: '507f1f77bcf86cd799439021',
                    },
                    partner: null,
                    route_chain_accounts: new Map(),
                },
            }
        );

        expect(templateData.routing.collection_location_id).toBe(COLLECTION_LOCATION_ID);
        expect(templateData.routing.collection_location).toEqual({
            id: COLLECTION_LOCATION_ID,
            name: 'Damascus Branch',
            name_ar: 'فرع دمشق',
            destination_id: '507f1f77bcf86cd799439021',
        });
    });

    it('emits the typed partner hop with raw partner_id and the resolved partner ref', () => {
        const templateData = buildTemplateData(
            {
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            },
            {
                routingRefs: {
                    collection_location: null,
                    partner: { id: PARTNER_ID, name: 'Damascus Express' },
                    route_chain_accounts: new Map(),
                },
            }
        );

        // Top-level partner_id is retired; partner_id stays on the typed hop.
        expect(Object.prototype.hasOwnProperty.call(templateData.routing, 'partner_id')).toBe(false);
        expect(templateData.routing.partner).toEqual({
            id: PARTNER_ID,
            name: 'Damascus Express',
        });
        expect(templateData.routing.route_chain.hops[0]).toEqual({
            index: 0,
            type: 'partner',
            partner_id: PARTNER_ID,
            status: 'pending',
        });
    });

    it('emits route_chain hops in order with raw account_id and resolved account ref', () => {
        const templateData = buildTemplateData(
            {
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'completed' },
                        { index: 1, type: 'account', account_id: HOP_ACCOUNT_B, status: 'pending' },
                    ],
                },
            },
            {
                routingRefs: {
                    collection_location: null,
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
                type: 'account', account_id: HOP_ACCOUNT_A,
                account: { id: HOP_ACCOUNT_A, name: 'Origin Logistics' },
                status: 'completed',
            },
            {
                index: 1,
                type: 'account', account_id: HOP_ACCOUNT_B,
                account: { id: HOP_ACCOUNT_B, name: 'Destination Logistics' },
                status: 'pending',
            },
        ]);
    });

    it('returns account: null (not { id, name: null }) when a hop account cannot be resolved', () => {
        const templateData = buildTemplateData(
            {
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }],
                },
            },
            {
                routingRefs: {
                    collection_location: null,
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
                collection_location_id: COLLECTION_LOCATION_ID,
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    collection_location: null,
                    partner: null,
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, null]]),
                },
            }
        );

        expect(templateData.routing.collection_location_id).toBe(COLLECTION_LOCATION_ID);
        expect(templateData.routing.collection_location).toBeNull();
        // Top-level partner_id is retired from the label routing block.
        expect(Object.prototype.hasOwnProperty.call(templateData.routing, 'partner_id')).toBe(false);
        expect(templateData.routing.partner).toBeNull();
        expect(templateData.routing.route_chain.hops[0]).toEqual({
            index: 0,
            type: 'account', account_id: HOP_ACCOUNT_A,
            account: null,
            status: 'pending',
        });
    });

    it('does not introduce forbidden display constructs in template data', () => {
        const templateData = buildTemplateData(
            {
                collection_location_id: COLLECTION_LOCATION_ID,
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    collection_location: { id: COLLECTION_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                    partner: null,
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

    it('does not smuggle raw routing IDs or template placeholders into rendered HTML', async () => {
        // Phase 2 changes the relationship between routing data and
        // rendered HTML on purpose: when a partner shape is present, the
        // partner/hop optional block becomes visible and renders the
        // resolved partner name. The byte-equality invariant from Phase 1
        // is therefore replaced with the narrower invariant that raw IDs
        // and `{{...}}` placeholders never leak — see the dedicated
        // partner-line tests later in this file for the visibility
        // contract.
        const withRouting = buildTemplateData(
            {
                handover_method: 'drop_off',
                collection_location_id: COLLECTION_LOCATION_ID,
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    collection_location: { id: COLLECTION_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                    partner: null,
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'Logistics' }]]),
                },
            }
        );

        const withRoutingHtml = await buildShipmentLabelHtml({
            templateData: withRouting,
            barcodeSvg: '<svg class="barcode-svg"></svg>',
            qrSvg: '<svg class="qr-code-svg"></svg>',
        });

        expect(withRoutingHtml).not.toContain('{{routing');
        expect(withRoutingHtml).not.toContain('{{partner_line_text}}');
        expect(withRoutingHtml).not.toContain(COLLECTION_LOCATION_ID);
        expect(withRoutingHtml).not.toContain(PARTNER_ID);
        expect(withRoutingHtml).not.toContain(HOP_ACCOUNT_A);
    });
});

describe('buildShipmentLabelTemplateData Phase 2 — origin variant', () => {
    it('logistics-origin: preserves the legacy sender layout fields and hides the customer sender block', () => {
        const templateData = buildTemplateData(
            { sender: { name: 'Sender Name', phone: '0931111111', company_name: 'IGNORED' } },
            {}
        );
        // Default fixture has no `originAccount` argument — the helper
        // must default to `logistics_origin`.
        expect(templateData.origin).toEqual({
            variant: 'logistics_origin',
            account_type: null,
        });
        // Logistics layout: legacy `sender.name` + `sender.phone` carry
        // the rendered values; `sender.company_name` is data-only and
        // never reaches the rendered HTML because the customer block is
        // hidden.
        expect(templateData.sender.name).toBe('Sender Name');
        expect(templateData.sender.phone).toBe('0931 111 111');
        expect(templateData.sender.company_name).toBe('IGNORED');
        expect(templateData.blocks.sender_logistics.visible).toBe(true);
        expect(templateData.blocks.sender_customer.visible).toBe(false);
    });

    it('customer-origin: builds the four-line sender block from company / origin city / contact / phone and hides the logistics block', () => {
        // Helper that injects a customer originAccount alongside the
        // existing buildTemplateData default fixture.
        const templateData = buildShipmentLabelTemplateData({
            shipment: buildShipment({
                sender: { name: 'Origin Contact', phone: '0935551234', company_name: 'Customer Co' },
            }),
            shipmentPackage: { package_index: 1, package_tracking_id: '172217497848-01' },
            resolvedNames: { from_city_name: 'HAMA', to_city_name: 'DAMASCUS' },
            originAccount: { account_type: 'customer' },
        });

        expect(templateData.origin).toEqual({
            variant: 'customer_origin',
            account_type: 'customer',
        });
        // Customer-origin sender block sources:
        //   primary line   → sender.company_name
        //   secondary line → resolvedNames.from_city_name (origin city)
        //   contact line   → sender.name + formatted sender.phone
        expect(templateData.sender.company_name).toBe('Customer Co');
        expect(templateData.route.from_city_name).toBe('HAMA');
        expect(templateData.sender.name).toBe('Origin Contact');
        expect(templateData.sender.phone).toBe('0935 551 234');
        expect(templateData.blocks.sender_customer.visible).toBe(true);
        expect(templateData.blocks.sender_logistics.visible).toBe(false);
    });

    it('customer-origin with missing optional sender fields falls back to "-" and never crashes', () => {
        const templateData = buildShipmentLabelTemplateData({
            shipment: buildShipment({ sender: { phone: '+963938888408' } }),
            shipmentPackage: { package_index: 1, package_tracking_id: '172217497848-01' },
            resolvedNames: { from_city_name: 'HAMA', to_city_name: 'DAMASCUS' },
            originAccount: { account_type: 'customer' },
        });

        expect(templateData.sender.name).toBe('-');
        expect(templateData.sender.company_name).toBe('-');
        expect(templateData.sender.phone).toBe('0938 888 408');
        expect(templateData.blocks.sender_customer.visible).toBe(true);
    });
});

describe('buildShipmentLabelTemplateData Phase 2 — recipient company', () => {
    it('shows the recipient_company block when recipient.company_name is present', () => {
        const templateData = buildTemplateData({
            recipient: { name: 'Recipient Name', phone: '0932222222', company_name: 'Recipient Inc' },
        });
        expect(templateData.recipient.company_name).toBe('Recipient Inc');
        expect(templateData.blocks.recipient_company.visible).toBe(true);
    });

    it('hides the recipient_company block when recipient.company_name is absent (legacy behavior)', () => {
        const templateData = buildTemplateData({
            recipient: { name: 'Recipient Name', phone: '0932222222' },
        });
        expect(templateData.recipient.company_name).toBe('');
        expect(templateData.blocks.recipient_company.visible).toBe(false);
    });
});

describe('buildShipmentLabelTemplateData Phase 2 — partner / hop line', () => {
    // On-platform / account-backed routing renders the resolved first
    // hop account name. The shipment carries route-chain hops only;
    // `partner_id` is null because linked / on-platform selection
    // resolves into `route_chain` at create time.
    it('on-platform routing renders the first route-chain hop account name', () => {
        const templateData = buildTemplateData(
            {
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' },
                        { index: 1, type: 'account', account_id: HOP_ACCOUNT_B, status: 'pending' },
                    ],
                },
            },
            {
                routingRefs: {
                    collection_location: null,
                    partner: null,
                    route_chain_accounts: new Map([
                        [HOP_ACCOUNT_A, { id: HOP_ACCOUNT_A, name: 'First Hop Logistics' }],
                        [HOP_ACCOUNT_B, { id: HOP_ACCOUNT_B, name: 'Second Hop Logistics' }],
                    ]),
                },
            }
        );

        expect(templateData.partner.line_text).toBe('First Hop Logistics');
        expect(templateData.partner.visible).toBe(true);
        expect(templateData.blocks.partner.visible).toBe(true);
    });

    // Off-platform partner shipments — `partner_id` set, empty
    // `route_chain.hops[]` — render the resolved partner name. The
    // label helper's hop branch is skipped because hops is empty.
    it('off-platform partner shape renders the resolved partner name', () => {
        const templateData = buildTemplateData(
            { partner_id: PARTNER_ID },
            {
                routingRefs: {
                    collection_location: null,
                    partner: { id: PARTNER_ID, name: 'Local Partner Co' },
                    route_chain_accounts: new Map(),
                },
            }
        );

        expect(templateData.partner.line_text).toBe('Local Partner Co');
        expect(templateData.blocks.partner.visible).toBe(true);
    });

    it('renders no partner line for private fleet / collection-location-only paths', () => {
        // Private fleet: no partner_id, no route_chain.
        const privateFleet = buildTemplateData();
        expect(privateFleet.partner.line_text).toBe('');
        expect(privateFleet.blocks.partner.visible).toBe(false);

        // Collection-location only: collection_location_id set, but no partner /
        // route_chain. Partner block stays hidden.
        const pickupOnly = buildTemplateData(
            { collection_location_id: COLLECTION_LOCATION_ID },
            {
                routingRefs: {
                    collection_location: { id: COLLECTION_LOCATION_ID, name: 'Branch', name_ar: null, destination_id: null },
                    partner: null,
                    route_chain_accounts: new Map(),
                },
            }
        );
        expect(pickupOnly.partner.line_text).toBe('');
        expect(pickupOnly.blocks.partner.visible).toBe(false);
    });

    // On-platform routing whose first hop account cannot be resolved
    // emits an empty partner line and hides the partner block. There
    // is no spurious local-partner fallback because the off-platform
    // and on-platform shapes are mutually exclusive — an on-platform
    // shipment carries no `partner_id` to fall back to. No raw IDs
    // leak into the rendered partner line.
    it('on-platform routing with an unresolved first-hop account hides the partner line (no spurious fallback)', () => {
        const templateData = buildTemplateData(
            {
                route_chain: { hops: [{ index: 0, type: 'account', account_id: HOP_ACCOUNT_A, status: 'pending' }] },
            },
            {
                routingRefs: {
                    collection_location: null,
                    partner: null,
                    route_chain_accounts: new Map([[HOP_ACCOUNT_A, null]]),
                },
            }
        );

        expect(templateData.partner.line_text).toBe('');
        expect(templateData.blocks.partner.visible).toBe(false);
        const serialized = JSON.stringify(templateData.partner);
        expect(serialized).not.toContain(HOP_ACCOUNT_A);
    });
});

describe('buildShipmentLabelTemplateData Phase 2 — COD + package count', () => {
    it('blocks.cod.visible follows shipment.is_cod', () => {
        expect(buildTemplateData({ is_cod: true, cod_amount: 12 }).blocks.cod.visible).toBe(true);
        expect(buildTemplateData({ is_cod: false }).blocks.cod.visible).toBe(false);
    });

    it('package_count_display is "1" for single-package shipments', () => {
        const templateData = buildTemplateData({ package_count: 1 });
        expect(templateData.package_count_display).toBe('1');
        expect(templateData.package.count_display).toBe('1');
        expect(templateData.package.total).toBe(1);
    });

    it('package_count_display preserves the index/total format for multi-package shipments', () => {
        const templateData = buildShipmentLabelTemplateData({
            shipment: buildShipment({ package_count: 4 }),
            shipmentPackage: { package_index: 2, package_tracking_id: '172217497848-02' },
            resolvedNames: { from_city_name: 'HAMA', to_city_name: 'DAMASCUS' },
        });
        expect(templateData.package_count_display).toBe('2 / 4');
        expect(templateData.package.count_display).toBe('2 / 4');
        expect(templateData.package.total).toBe(4);
    });
});
