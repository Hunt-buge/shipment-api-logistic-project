const ShipmentEventsModel = require('../src/modules/shipments/events/shipments.events.model');
const {
    SHIPMENT_EVENT_TYPES,
    CONFIRMATION_STATES,
    HOLDER_TYPES,
} = require('../src/modules/shipments/lifecycle/shipments.lifecycle.constants');

describe('shipment_events model — v3 contract', () => {
    const paths = ShipmentEventsModel.schema.paths;

    it('uses the physical mongoose collection name shipment_events', () => {
        expect(ShipmentEventsModel.collection.name).toBe('shipment_events');
    });

    it('declares only the v3 event-contract fields', () => {
        expect(paths.shipment_id).toBeTruthy();
        expect(paths.sequence_no).toBeTruthy();
        expect(paths.event_type).toBeTruthy();
        expect(paths.from_holder).toBeTruthy();
        expect(paths.to_holder).toBeTruthy();
        expect(paths.confirmation_state).toBeTruthy();
        expect(paths.corrects_event_id).toBeTruthy();
        expect(paths.initiated_by_user_id).toBeTruthy();
        expect(paths.reported_by_account_id).toBeTruthy();
        expect(paths.created_at).toBeTruthy();
        expect(paths.updated_at).toBeTruthy();
    });

    it('does not declare any pre-v3 fields', () => {
        expect(paths.action).toBeUndefined();
        expect(paths.status_before).toBeUndefined();
        expect(paths.status_after).toBeUndefined();
        expect(paths.occurred_at).toBeUndefined();
        expect(paths.confirmation_method).toBeUndefined();
        expect(paths.confirmed_by_user_id).toBeUndefined();
        expect(paths.confirmed_at).toBeUndefined();
        expect(paths.proof_ref).toBeUndefined();
        expect(paths.reason_code).toBeUndefined();
        expect(paths.override_reason).toBeUndefined();
    });

    it('locks event_type to the canonical v3 set', () => {
        expect(paths.event_type.enumValues).toEqual([...SHIPMENT_EVENT_TYPES]);
        for (const forbidden of [
            'create_shipment',
            'pickup_from_sender',
            'receive_at_location',
            'handover_to_account',
            'dispatch_to_driver',
            'deliver_to_recipient',
        ]) {
            expect(paths.event_type.enumValues).not.toContain(forbidden);
        }
    });

    it('locks confirmation_state to the canonical v3 set', () => {
        expect(paths.confirmation_state.enumValues).toEqual([...CONFIRMATION_STATES]);
        expect(paths.confirmation_state.enumValues).not.toContain('unconfirmed');
    });

    it('uses v3 holder vocabulary on holder snapshots and excludes generic contact', () => {
        const fromHolderEnum = ShipmentEventsModel.schema
            .path('from_holder').schema.path('holder_type').enumValues;
        const toHolderEnum = ShipmentEventsModel.schema
            .path('to_holder').schema.path('holder_type').enumValues;

        expect(fromHolderEnum).toEqual([...HOLDER_TYPES]);
        expect(toHolderEnum).toEqual([...HOLDER_TYPES]);
        expect(fromHolderEnum).toContain('sender');
        expect(fromHolderEnum).toContain('recipient');
        expect(fromHolderEnum).toContain('partner');
        expect(fromHolderEnum).not.toContain('contact');
    });

    it('exposes partner_id and contact_id on holder snapshots so partner/sender/recipient holders are structurally distinct', () => {
        const fromHolder = ShipmentEventsModel.schema.path('from_holder').schema.paths;
        expect(fromHolder.partner_id).toBeTruthy();
        expect(fromHolder.contact_id).toBeTruthy();
    });

    it('keeps the unique (shipment_id, sequence_no) ordering index', () => {
        const indexes = ShipmentEventsModel.schema.indexes();
        const sequenceIndex = indexes.find(
            ([fields]) => fields.shipment_id === 1 && fields.sequence_no === 1
        );
        expect(sequenceIndex).toBeTruthy();
        expect(sequenceIndex[1].unique).toBe(true);
    });

    it('does not index by occurred_at (the field is removed)', () => {
        const indexes = ShipmentEventsModel.schema.indexes();
        const occurredIndex = indexes.find(
            ([fields]) => Object.prototype.hasOwnProperty.call(fields, 'occurred_at')
        );
        expect(occurredIndex).toBeUndefined();
    });

    it('rejects an event written without v3-required fields', () => {
        const doc = new ShipmentEventsModel({
            shipment_id: '507f1f77bcf86cd799439001',
            sequence_no: 1,
            initiated_by_user_id: '507f1f77bcf86cd799439002',
        });
        const err = doc.validateSync();
        expect(err).toBeTruthy();
        expect(err.errors.event_type).toBeTruthy();
        expect(err.errors.confirmation_state).toBeTruthy();
    });

    it('rejects an event whose holder snapshot uses a non-v3 holder_type (e.g. contact)', () => {
        const doc = new ShipmentEventsModel({
            shipment_id: '507f1f77bcf86cd799439001',
            sequence_no: 1,
            event_type: 'created',
            confirmation_state: 'confirmed',
            initiated_by_user_id: '507f1f77bcf86cd799439002',
            to_holder: { holder_type: 'contact' },
        });
        const err = doc.validateSync();
        expect(err).toBeTruthy();
        expect(err.errors['to_holder.holder_type']).toBeTruthy();
    });

    it('accepts a minimal v3 event row', () => {
        const doc = new ShipmentEventsModel({
            shipment_id: '507f1f77bcf86cd799439001',
            sequence_no: 1,
            event_type: 'created',
            confirmation_state: 'confirmed',
            initiated_by_user_id: '507f1f77bcf86cd799439002',
            to_holder: {
                holder_type: 'sender',
                contact_id: '507f1f77bcf86cd799439003',
            },
        });
        expect(doc.validateSync()).toBeUndefined();
    });

    it('accepts sender and recipient as person-backed physical custody holders', () => {
        for (const holder_type of ['sender', 'recipient']) {
            const doc = new ShipmentEventsModel({
                shipment_id: '507f1f77bcf86cd799439001',
                sequence_no: 1,
                event_type: 'transferred',
                confirmation_state: 'confirmed',
                initiated_by_user_id: '507f1f77bcf86cd799439002',
                to_holder: {
                    holder_type,
                    contact_id: '507f1f77bcf86cd799439003',
                },
            });
            expect(doc.validateSync()).toBeUndefined();
        }
    });

    it('rejects a sender holder snapshot that carries account_id', () => {
        const doc = new ShipmentEventsModel({
            shipment_id: '507f1f77bcf86cd799439001',
            sequence_no: 1,
            event_type: 'transferred',
            confirmation_state: 'confirmed',
            initiated_by_user_id: '507f1f77bcf86cd799439002',
            to_holder: {
                holder_type: 'sender',
                account_id: '507f1f77bcf86cd799439004',
            },
        });
        const err = doc.validateSync();
        expect(err).toBeTruthy();
        expect(err.errors['to_holder.holder_type']).toBeTruthy();
    });

    it('rejects a recipient holder snapshot that carries location_id or partner_id', () => {
        for (const extra of ['location_id', 'partner_id']) {
            const doc = new ShipmentEventsModel({
                shipment_id: '507f1f77bcf86cd799439001',
                sequence_no: 1,
                event_type: 'transferred',
                confirmation_state: 'confirmed',
                initiated_by_user_id: '507f1f77bcf86cd799439002',
                to_holder: {
                    holder_type: 'recipient',
                    [extra]: '507f1f77bcf86cd799439005',
                },
            });
            const err = doc.validateSync();
            expect(err).toBeTruthy();
            expect(err.errors['to_holder.holder_type']).toBeTruthy();
        }
    });
});
