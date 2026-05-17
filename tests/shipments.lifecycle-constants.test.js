const {
    SHIPMENT_STATUSES,
    SHIPMENT_EVENT_TYPES,
    CONFIRMATION_STATES,
    HOLDER_TYPES,
    SHIPMENT_ROUTE_CHAIN_HOP_STATUSES,
    SHIPMENT_ROUTE_CHAIN_MAX_HOPS,
} = require('../src/modules/shipments/lifecycle/shipments.lifecycle.constants');

describe('shipments.lifecycle.constants — v3 vocabulary', () => {
    it('SHIPMENT_STATUSES is exactly the v3 canonical set', () => {
        expect([...SHIPMENT_STATUSES]).toEqual([
            'created',
            'awaiting_pickup',
            'in_transit',
            'ready_for_collection',
            'out_for_delivery',
            'delivery_failed',
            'delivered',
            'returning',
            'returned',
            'cancelled',
        ]);
    });

    it('SHIPMENT_EVENT_TYPES is exactly the v3 canonical set', () => {
        expect([...SHIPMENT_EVENT_TYPES]).toEqual([
            'created',
            'picked_up',
            'transferred',
            'out_for_delivery',
            'delivery_attempted',
            'delivered',
            'delivery_failed',
            'return_started',
            'returned',
            'corrected',
            'disputed',
        ]);
    });

    it('SHIPMENT_EVENT_TYPES does not contain endpoint-specific or legacy event types', () => {
        for (const forbidden of [
            'create_shipment',
            'pickup_from_sender',
            'receive_at_location',
            'handover_to_account',
            'dispatch_to_driver',
            'deliver_to_recipient',
        ]) {
            expect(SHIPMENT_EVENT_TYPES).not.toContain(forbidden);
        }
    });

    it('CONFIRMATION_STATES is exactly the v3 canonical set and excludes unconfirmed', () => {
        expect([...CONFIRMATION_STATES]).toEqual([
            'reported',
            'confirmed',
            'rejected',
            'disputed',
            'corrected',
        ]);
        expect(CONFIRMATION_STATES).not.toContain('unconfirmed');
    });

    it('HOLDER_TYPES includes sender and recipient as v3 holder types', () => {
        expect(HOLDER_TYPES).toContain('sender');
        expect(HOLDER_TYPES).toContain('recipient');
    });

    it('HOLDER_TYPES does not include generic contact', () => {
        expect(HOLDER_TYPES).not.toContain('contact');
    });

    it('HOLDER_TYPES is exactly the v3 canonical operational + person set', () => {
        expect([...HOLDER_TYPES]).toEqual([
            'account',
            'driver',
            'location',
            'partner',
            'sender',
            'recipient',
        ]);
    });

    it('all four constant arrays are frozen so they cannot be mutated at runtime', () => {
        expect(Object.isFrozen(SHIPMENT_STATUSES)).toBe(true);
        expect(Object.isFrozen(SHIPMENT_EVENT_TYPES)).toBe(true);
        expect(Object.isFrozen(CONFIRMATION_STATES)).toBe(true);
        expect(Object.isFrozen(HOLDER_TYPES)).toBe(true);
    });

    describe('route-chain vocabulary', () => {
        it('SHIPMENT_ROUTE_CHAIN_HOP_STATUSES is exactly the canonical set in canonical order', () => {
            expect([...SHIPMENT_ROUTE_CHAIN_HOP_STATUSES]).toEqual([
                'pending',
                'active',
                'completed',
                'cancelled',
            ]);
        });

        it('SHIPMENT_ROUTE_CHAIN_HOP_STATUSES is frozen', () => {
            expect(Object.isFrozen(SHIPMENT_ROUTE_CHAIN_HOP_STATUSES)).toBe(true);
        });

        it('SHIPMENT_ROUTE_CHAIN_MAX_HOPS is the backend product policy of 4', () => {
            expect(SHIPMENT_ROUTE_CHAIN_MAX_HOPS).toBe(4);
        });
    });
});
