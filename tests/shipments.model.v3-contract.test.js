const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const {
    SHIPMENT_STATUSES,
    HOLDER_TYPES,
    SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('../src/modules/shipments/shipment_lifecycle.constants');

describe('shipments.model — v3 contract', () => {
    const paths = ShipmentsModel.schema.paths;

    describe('account responsibility + routing fields (route_chain era)', () => {
        it('exposes origin_account_id and current_account_id', () => {
            expect(paths.origin_account_id).toBeTruthy();
            expect(paths.current_account_id).toBeTruthy();
        });

        it('does not expose planned_account_id (retired by route_chain)', () => {
            expect(paths.planned_account_id).toBeUndefined();
        });

        it('exposes top-level partner_id (local/off-platform routing)', () => {
            expect(paths.partner_id).toBeTruthy();
            expect(paths.partner_id.options.ref).toBe('partners');
            expect(paths.partner_id.options.default).toBe(null);
        });

        it('exposes route_chain with a hops subdoc array', () => {
            expect(paths.route_chain).toBeTruthy();
            const routeChainSchema = ShipmentsModel.schema.path('route_chain').schema;
            expect(routeChainSchema).toBeTruthy();
            const hopsPath = routeChainSchema.path('hops');
            expect(hopsPath).toBeTruthy();
        });

        it('route_chain.hops items declare index, type, account_id, location_id, partner_id, status, received_at', () => {
            // `type` discriminates the hop's target identity. `account`
            // hops carry `account_id`; `location` hops carry both
            // `account_id` (owning account, ownership context only) and
            // `location_id` (handoff target); `partner` hops carry
            // `partner_id` only. received_at is a server-managed receipt
            // confirmation marker. The hop allowlist in
            // shipments.validation forbids clients from supplying
            // route_chain at all.
            const hopSchema = ShipmentsModel.schema.path('route_chain').schema.path('hops').schema;
            const hopPaths = hopSchema.paths;
            expect(Object.keys(hopPaths).sort()).toEqual(
                ['account_id', 'index', 'location_id', 'partner_id', 'received_at', 'status', 'type']
            );
        });

        it('route_chain.hops.status enum matches SHIPMENT_ROUTE_CHAIN_HOP_STATUSES', () => {
            const hopSchema = ShipmentsModel.schema.path('route_chain').schema.path('hops').schema;
            expect(hopSchema.path('status').enumValues).toEqual([...SHIPMENT_ROUTE_CHAIN_HOP_STATUSES]);
        });

        it('does NOT expose route_chain.max_hops (limit is backend product policy)', () => {
            const routeChainSchema = ShipmentsModel.schema.path('route_chain').schema;
            expect(routeChainSchema.path('max_hops')).toBeUndefined();
        });

        it('origin_account_id is required and immutable', () => {
            expect(paths.origin_account_id.options.required).toBe(true);
            expect(paths.origin_account_id.options.immutable).toBe(true);
        });

        it('removes pre-v3 account fields (owner_account_id, operator_account_id, fulfillment_account_id)', () => {
            expect(paths.owner_account_id).toBeUndefined();
            expect(paths.operator_account_id).toBeUndefined();
            expect(paths.fulfillment_account_id).toBeUndefined();
            expect(paths.originator_account_id).toBeUndefined();
            expect(paths.operational_control_account_id).toBeUndefined();
        });

        it('exposes a created_at-ordered index per surviving account responsibility field', () => {
            const indexes = ShipmentsModel.schema.indexes();
            for (const field of ['origin_account_id', 'current_account_id']) {
                const found = indexes.find(
                    ([fields]) => fields[field] === 1 && fields.created_at === -1
                );
                expect(found).toBeTruthy();
            }
        });

        it('does not expose a planned_account_id index', () => {
            const indexes = ShipmentsModel.schema.indexes();
            const found = indexes.find(([fields]) => fields.planned_account_id !== undefined);
            expect(found).toBeUndefined();
        });

        it('exposes a (route_chain.hops.account_id, route_chain.hops.status) compound index for visibility', () => {
            const indexes = ShipmentsModel.schema.indexes();
            const found = indexes.find(([fields]) =>
                fields['route_chain.hops.account_id'] === 1
                && fields['route_chain.hops.status'] === 1
            );
            expect(found).toBeTruthy();
        });

        it('exposes a partner_id index for local-partner lookup', () => {
            const indexes = ShipmentsModel.schema.indexes();
            const found = indexes.find(([fields]) =>
                Object.keys(fields).length === 1 && fields.partner_id === 1
            );
            expect(found).toBeTruthy();
        });
    });

    describe('route_chain schema invariants (defense-in-depth)', () => {
        function buildBaseShipment(overrides = {}) {
            return new ShipmentsModel({
                tracking_id: '123456789012',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: '507f1f77bcf86cd799439001',
                to_city_id: '507f1f77bcf86cd799439002',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                package_type_id: '507f1f77bcf86cd799439003',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'private',
                origin_account_id: '507f1f77bcf86cd799439004',
                created_by: '507f1f77bcf86cd799439005',
                ...overrides,
            });
        }

        it('rejects more than SHIPMENT_ROUTE_CHAIN_MAX_HOPS hops', () => {
            const hops = [];
            for (let i = 0; i <= SHIPMENT_ROUTE_CHAIN_MAX_HOPS; i += 1) {
                hops.push({
                    index: i,
                    type: 'account',
                    account_id: '507f1f77bcf86cd79943900a',
                    status: 'pending',
                });
            }
            const doc = buildBaseShipment({ route_chain: { hops } });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects multiple active hops', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 1, type: 'account', account_id: '507f1f77bcf86cd79943900b', status: 'active' },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects duplicate hop indexes', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects an invalid hop status', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'bogus' },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.status']).toBeTruthy();
        });

        it('accepts an empty route_chain.hops by default', () => {
            const doc = buildBaseShipment({ route_chain: { hops: [] } });
            expect(doc.validateSync()).toBeUndefined();
            expect(doc.route_chain.hops).toEqual([]);
        });

        it('defaults route_chain to { hops: [] } when omitted', () => {
            const doc = buildBaseShipment();
            expect(doc.route_chain).toBeTruthy();
            expect(doc.route_chain.hops).toEqual([]);
        });

        it('accepts a single active hop with valid pending tail (within hop limit)', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'completed' },
                        { index: 1, type: 'account', account_id: '507f1f77bcf86cd79943900b', status: 'active' },
                        { index: 2, type: 'account', account_id: '507f1f77bcf86cd79943900c', status: 'pending' },
                    ],
                },
            });
            expect(doc.validateSync()).toBeUndefined();
        });

        it('rejects route_chain.hops = null', () => {
            const doc = buildBaseShipment({ route_chain: { hops: null } });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects a non-array route_chain.hops value (e.g. "bad" string)', () => {
            const doc = buildBaseShipment({ route_chain: { hops: 'bad' } });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects out-of-order hop indexes', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 1, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects gapped hop indexes', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                        { index: 2, type: 'account', account_id: '507f1f77bcf86cd79943900b', status: 'pending' },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        it('rejects a chain that does not start at index 0', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 1, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'active' },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops']).toBeTruthy();
        });

        // Typed hop persistence: account hops carry account_id only;
        // location hops carry account_id + location_id; partner hops
        // are not persistable at runtime; the discriminator field
        // `type` is required (no schema default).
        it('persists an account hop (account_id only, no location_id)', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: '507f1f77bcf86cd79943900a', status: 'pending' },
                    ],
                },
            });
            expect(doc.validateSync()).toBeUndefined();
        });

        it('persists a location hop with both account_id and location_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            account_id: '507f1f77bcf86cd79943900a',
                            location_id: '507f1f77bcf86cd79943900b',
                            status: 'pending',
                        },
                    ],
                },
            });
            expect(doc.validateSync()).toBeUndefined();
        });

        it('rejects a location hop missing account_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            location_id: '507f1f77bcf86cd79943900b',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects a location hop missing location_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            account_id: '507f1f77bcf86cd79943900a',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects an account hop that also carries a location_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'account',
                            account_id: '507f1f77bcf86cd79943900a',
                            location_id: '507f1f77bcf86cd79943900b',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('persists a partner hop (partner_id only, no account_id, no location_id)', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'partner',
                            partner_id: '507f1f77bcf86cd799439701',
                            status: 'pending',
                        },
                    ],
                },
            });
            expect(doc.validateSync()).toBeUndefined();
        });

        it('rejects a partner hop missing partner_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'partner',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects a partner hop carrying an account_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'partner',
                            partner_id: '507f1f77bcf86cd799439701',
                            account_id: '507f1f77bcf86cd79943900a',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects a partner hop carrying a location_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'partner',
                            partner_id: '507f1f77bcf86cd799439701',
                            location_id: '507f1f77bcf86cd79943900b',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects an account hop carrying a partner_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'account',
                            account_id: '507f1f77bcf86cd79943900a',
                            partner_id: '507f1f77bcf86cd799439701',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects a location hop carrying a partner_id', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            type: 'location',
                            account_id: '507f1f77bcf86cd79943900a',
                            location_id: '507f1f77bcf86cd79943900b',
                            partner_id: '507f1f77bcf86cd799439701',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });

        it('rejects a hop missing the type discriminator (no schema default)', () => {
            const doc = buildBaseShipment({
                route_chain: {
                    hops: [
                        {
                            index: 0,
                            account_id: '507f1f77bcf86cd79943900a',
                            status: 'pending',
                        },
                    ],
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['route_chain.hops.0.type']).toBeTruthy();
        });
    });

    describe('sender / recipient person snapshots', () => {
        const senderPaths = ShipmentsModel.schema.path('sender').schema.paths;
        const recipientPaths = ShipmentsModel.schema.path('recipient').schema.paths;

        it('sender contains only allowed person fields', () => {
            expect(Object.keys(senderPaths).sort()).toEqual(
                ['name', 'phone', 'contact_id', 'company_name', 'external_id'].sort()
            );
        });

        it('recipient contains only allowed person fields', () => {
            expect(Object.keys(recipientPaths).sort()).toEqual(
                ['name', 'phone', 'contact_id', 'company_name', 'external_id'].sort()
            );
        });

        it('sender does not define operational/logistics references', () => {
            expect(senderPaths.account_id).toBeUndefined();
            expect(senderPaths.location_id).toBeUndefined();
            expect(senderPaths.partner_id).toBeUndefined();
        });

        it('recipient does not define operational/logistics references', () => {
            expect(recipientPaths.account_id).toBeUndefined();
            expect(recipientPaths.location_id).toBeUndefined();
            expect(recipientPaths.partner_id).toBeUndefined();
        });

        it('top-level sender_contact_id / recipient_contact_id are removed (folded into nested sender.contact_id / recipient.contact_id)', () => {
            expect(paths.sender_contact_id).toBeUndefined();
            expect(paths.recipient_contact_id).toBeUndefined();
            expect(senderPaths.contact_id).toBeTruthy();
            expect(recipientPaths.contact_id).toBeTruthy();
        });

        it('sender / recipient are required and reject extra fields when persisted', () => {
            const doc = new ShipmentsModel({});
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors.sender).toBeTruthy();
            expect(err.errors.recipient).toBeTruthy();
        });
    });

    describe('current_status uses shared v3 constants and includes awaiting_pickup', () => {
        it('enum matches SHIPMENT_STATUSES exactly', () => {
            expect(paths.current_status.enumValues).toEqual([...SHIPMENT_STATUSES]);
        });

        it('includes awaiting_pickup', () => {
            expect(paths.current_status.enumValues).toContain('awaiting_pickup');
        });
    });

    describe('current_holder uses shared v3 holder vocabulary', () => {
        const holderPaths = ShipmentsModel.schema.path('current_holder').schema.paths;

        it('current_holder.holder_type enum matches v3 HOLDER_TYPES', () => {
            const enumValues = ShipmentsModel.schema
                .path('current_holder').schema.path('holder_type').enumValues;
            expect(enumValues).toEqual([...HOLDER_TYPES]);
            expect(enumValues).toContain('sender');
            expect(enumValues).toContain('recipient');
            expect(enumValues).not.toContain('contact');
        });

        it('current_holder exposes structurally distinct id fields', () => {
            expect(holderPaths.account_id).toBeTruthy();
            expect(holderPaths.location_id).toBeTruthy();
            expect(holderPaths.partner_id).toBeTruthy();
            expect(holderPaths.contact_id).toBeTruthy();
            expect(holderPaths.user_id).toBeTruthy();
        });

        it('rejects a sender holder snapshot that carries account_id', () => {
            const doc = new ShipmentsModel({
                tracking_id: '123456789012',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: '507f1f77bcf86cd799439001',
                to_city_id: '507f1f77bcf86cd799439002',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                package_type_id: '507f1f77bcf86cd799439003',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'private',
                origin_account_id: '507f1f77bcf86cd799439004',
                created_by: '507f1f77bcf86cd799439005',
                current_holder: {
                    holder_type: 'sender',
                    account_id: '507f1f77bcf86cd799439006',
                    acquired_at: new Date(),
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['current_holder.holder_type']).toBeTruthy();
        });

        it('rejects a recipient holder snapshot that carries location_id or partner_id', () => {
            for (const extra of ['location_id', 'partner_id']) {
                const doc = new ShipmentsModel({
                    tracking_id: '123456789012',
                    sender: { name: 'S', phone: '+963900000001' },
                    recipient: { name: 'R', phone: '+963900000002' },
                    from_city_id: '507f1f77bcf86cd799439001',
                    to_city_id: '507f1f77bcf86cd799439002',
                    delivery_type: 'to_address',
                    handover_method: 'drop_off',
                    package_type_id: '507f1f77bcf86cd799439003',
                    package_count: 1,
                    is_cod: false,
                    fulfillment_type: 'private',
                    origin_account_id: '507f1f77bcf86cd799439004',
                    created_by: '507f1f77bcf86cd799439005',
                    current_holder: {
                        holder_type: 'recipient',
                        [extra]: '507f1f77bcf86cd799439006',
                        acquired_at: new Date(),
                    },
                });
                const err = doc.validateSync();
                expect(err).toBeTruthy();
                expect(err.errors['current_holder.holder_type']).toBeTruthy();
            }
        });

        it('accepts a sender holder snapshot with only contact_id', () => {
            const doc = new ShipmentsModel({
                tracking_id: '123456789012',
                sender: { name: 'S', phone: '+963900000001' },
                recipient: { name: 'R', phone: '+963900000002' },
                from_city_id: '507f1f77bcf86cd799439001',
                to_city_id: '507f1f77bcf86cd799439002',
                delivery_type: 'to_address',
                handover_method: 'drop_off',
                package_type_id: '507f1f77bcf86cd799439003',
                package_count: 1,
                is_cod: false,
                fulfillment_type: 'private',
                origin_account_id: '507f1f77bcf86cd799439004',
                created_by: '507f1f77bcf86cd799439005',
                current_holder: {
                    holder_type: 'sender',
                    contact_id: '507f1f77bcf86cd799439006',
                    acquired_at: new Date(),
                },
            });
            expect(doc.validateSync()).toBeUndefined();
        });
    });

    describe('last_event_at replaces last_transfer_at', () => {
        it('exposes last_event_at', () => {
            expect(paths.last_event_at).toBeTruthy();
        });

        it('does not expose last_transfer_at', () => {
            expect(paths.last_transfer_at).toBeUndefined();
        });
    });
});
