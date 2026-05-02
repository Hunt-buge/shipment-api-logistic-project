const ShipmentsModel = require('../src/modules/shipments/shipments.model');
const {
    SHIPMENT_STATUSES,
    HOLDER_TYPES,
} = require('../src/modules/shipments/shipment_lifecycle.constants');

describe('shipments.model — v3 Phase 1 contract', () => {
    const paths = ShipmentsModel.schema.paths;

    describe('account responsibility fields (locked v3 naming)', () => {
        it('exposes origin_account_id, current_account_id, planned_account_id', () => {
            expect(paths.origin_account_id).toBeTruthy();
            expect(paths.current_account_id).toBeTruthy();
            expect(paths.planned_account_id).toBeTruthy();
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

        it('exposes a created_at-ordered index per v3 account responsibility field', () => {
            const indexes = ShipmentsModel.schema.indexes();
            for (const field of ['origin_account_id', 'current_account_id', 'planned_account_id']) {
                const found = indexes.find(
                    ([fields]) => fields[field] === 1 && fields.created_at === -1
                );
                expect(found).toBeTruthy();
            }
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
