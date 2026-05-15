const { buildShipmentTimeline } = require('../src/modules/shipments/shipments.service.timeline');

function event(type, overrides = {}) {
    return {
        event_type: type,
        confirmation_state: 'confirmed',
        created_at: new Date('2026-05-01T00:00:00.000Z'),
        ...overrides,
    };
}

function shipment(overrides = {}) {
    return {
        _id: '507f1f77bcf86cd799439001',
        tracking_id: '111111111111',
        current_status: 'in_transit',
        delivery_type: 'to_address',
        created_at: new Date('2026-04-30T00:00:00.000Z'),
        last_event_at: new Date('2026-05-01T05:00:00.000Z'),
        route_chain: { hops: [] },
        ...overrides,
    };
}

describe('shipments.service.timeline.buildShipmentTimeline', () => {
    it('returns only created completed for cancelled shipments', () => {
        const result = buildShipmentTimeline({
            shipment: shipment({ current_status: 'cancelled' }),
            events: [event('created')],
        }, 'en');

        expect(result.map((entry) => entry.status)).toEqual([
            'completed',
            'pending',
            'pending',
            'pending',
        ]);
        expect(result.every((entry, idx) => idx === 0 || !entry.actor_label)).toBe(true);
    });

    it('emits collection_location terminal collected current and ready_for_collection completed', () => {
        const carrierBId = '507f1f77bcf86cd799439402';
        const created = new Date('2026-05-01T00:00:00.000Z');
        const collected = new Date('2026-05-01T08:00:00.000Z');
        const result = buildShipmentTimeline({
            shipment: shipment({
                current_status: 'delivered',
                delivery_type: 'collection_location',
                current_account_id: carrierBId,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: carrierBId, status: 'active' },
                    ],
                },
            }),
            events: [
                event('created', { created_at: created }),
                event('picked_up', { created_at: new Date('2026-05-01T01:00:00.000Z') }),
                event('transferred', {
                    created_at: new Date('2026-05-01T02:00:00.000Z'),
                    to_holder: { holder_type: 'account', account_id: carrierBId },
                }),
                event('delivered', {
                    created_at: collected,
                    to_holder: { holder_type: 'recipient' },
                }),
            ],
            accountNames: new Map([
                [carrierBId, { id: carrierBId, name: 'Carrier B' }],
            ]),
        }, 'en');

        expect(result.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'handed_to_shipping_partner',
            'heading_to_destination_city',
            'ready_for_collection',
            'collected',
        ]);
        expect(result[result.length - 1].status).toBe('current');
        expect(result[result.length - 1].key).toBe('collected');
        expect(result[result.length - 1].timestamp).toBe(collected.toISOString());
        const handed = result.find((entry) => entry.key === 'handed_to_shipping_partner');
        expect(handed.actor_label).toBe('Carrier B');
    });

    it('lazy admin: handed_to_shipping_partner stays achieved even without a confirmed receipt into first carrier', () => {
        const carrierAId = '507f1f77bcf86cd799439401';
        const carrierBId = '507f1f77bcf86cd799439402';
        const handedToA = new Date('2026-05-01T02:00:00.000Z');
        const handedToB = new Date('2026-05-01T03:00:00.000Z');

        const result = buildShipmentTimeline({
            shipment: shipment({
                current_status: 'delivered',
                current_account_id: carrierBId,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: carrierAId, status: 'completed', received_at: null },
                        { index: 1, type: 'account', account_id: carrierBId, status: 'active' },
                    ],
                },
            }),
            events: [
                event('created'),
                event('picked_up', { created_at: new Date('2026-05-01T01:00:00.000Z') }),
                event('transferred', {
                    created_at: handedToA,
                    to_holder: { holder_type: 'account', account_id: carrierAId },
                }),
                event('transferred', {
                    created_at: handedToB,
                    to_holder: { holder_type: 'account', account_id: carrierBId },
                }),
                event('out_for_delivery', { created_at: new Date('2026-05-01T04:00:00.000Z') }),
                event('delivered', {
                    created_at: new Date('2026-05-01T05:00:00.000Z'),
                    to_holder: { holder_type: 'recipient' },
                }),
            ],
            accountNames: new Map([
                [carrierAId, { id: carrierAId, name: 'Carrier A' }],
                [carrierBId, { id: carrierBId, name: 'Carrier B' }],
            ]),
        }, 'en');

        const byKey = Object.fromEntries(result.map((entry) => [entry.key, entry]));
        expect(byKey.handed_to_shipping_partner.actor_label).toBe('Carrier A');
        expect(byKey.handed_to_shipping_partner.status).toBe('completed');
        expect(byKey.handed_to_shipping_partner.timestamp).toBe(handedToA.toISOString());
        expect(byKey.arrived_at_destination_city.actor_label).toBe('Carrier B');
        expect(byKey.arrived_at_destination_city.timestamp).toBe(handedToB.toISOString());
        expect(byKey.delivered.status).toBe('current');
    });

    it('drops actor_label when account names are unresolved', () => {
        const carrierId = '507f1f77bcf86cd799439401';
        const result = buildShipmentTimeline({
            shipment: shipment({
                current_status: 'in_transit',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: carrierId, status: 'active' }] },
                current_account_id: carrierId,
            }),
            events: [
                event('created'),
                event('picked_up'),
                event('transferred', { to_holder: { holder_type: 'account', account_id: carrierId } }),
            ],
        }, 'en');

        const handed = result.find((entry) => entry.key === 'handed_to_shipping_partner');
        expect(handed.actor_label).toBeUndefined();
    });

    it('public timeline never carries internal action names or driver identifiers', () => {
        const carrierAId = '507f1f77bcf86cd799439401';
        const carrierBId = '507f1f77bcf86cd799439402';
        const result = buildShipmentTimeline({
            shipment: shipment({
                current_status: 'delivered',
                current_account_id: carrierBId,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: carrierAId, status: 'completed' },
                        { index: 1, type: 'account', account_id: carrierBId, status: 'active' },
                    ],
                },
            }),
            events: [
                event('created'),
                event('picked_up'),
                event('transferred', { to_holder: { holder_type: 'account', account_id: carrierAId } }),
                event('transferred', { to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439555' } }),
                event('transferred', { to_holder: { holder_type: 'account', account_id: carrierBId } }),
                event('out_for_delivery', { to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439666' } }),
                event('delivered', { to_holder: { holder_type: 'recipient' } }),
            ],
            accountNames: new Map([
                [carrierAId, { id: carrierAId, name: 'Carrier A' }],
                [carrierBId, { id: carrierBId, name: 'Carrier B' }],
            ]),
        }, 'en');

        const serialized = JSON.stringify(result);
        expect(serialized).not.toMatch(/user_id|driver|admin/i);
        expect(serialized).not.toMatch(/transfer_to_account|receive_from_account|dispatch_to_driver/);
        expect(serialized).not.toMatch(/route_chain|hops|account_id/);
    });

    it('rejected events do not advance the public story', () => {
        const carrierAId = '507f1f77bcf86cd799439401';
        const result = buildShipmentTimeline({
            shipment: shipment({
                current_status: 'in_transit',
                route_chain: { hops: [{ index: 0, type: 'account', account_id: carrierAId, status: 'pending' }] },
            }),
            events: [
                event('created'),
                event('picked_up', { confirmation_state: 'reported' }),
                event('transferred', {
                    confirmation_state: 'rejected',
                    to_holder: { holder_type: 'account', account_id: carrierAId },
                }),
            ],
            accountNames: new Map([
                [carrierAId, { id: carrierAId, name: 'Carrier A' }],
            ]),
        }, 'en');

        const byKey = Object.fromEntries(result.map((entry) => [entry.key, entry]));
        expect(byKey.handed_to_shipping_partner.status).toBe('pending');
        expect(byKey.handed_to_shipping_partner.actor_label).toBeUndefined();
        expect(byKey.handed_to_shipping_partner.timestamp).toBeUndefined();
    });

    describe('viewer-scoped context (Slice 3)', () => {
        const customerId = '507f1f77bcf86cd799439101';
        const carrierAId = '507f1f77bcf86cd799439401';
        const carrierBId = '507f1f77bcf86cd799439402';
        const carrierADriver = '507f1f77bcf86cd799439411';
        const carrierBDriver = '507f1f77bcf86cd799439412';

        // Explicit-receipt linked-carrier history: customer driver → A
        // (reported), A confirms receipt, A driver → B, B confirms receipt,
        // B driver out_for_delivery, delivered.
        function explicitReceiptEvents() {
            return [
                event('created', { created_at: new Date('2026-05-01T00:00:00.000Z') }),
                event('picked_up', {
                    created_at: new Date('2026-05-01T01:00:00.000Z'),
                    reported_by_account_id: customerId,
                    to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439301' },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T02:00:00.000Z'),
                    confirmation_state: 'reported',
                    reported_by_account_id: customerId,
                    to_holder: { holder_type: 'account', account_id: carrierAId },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T03:00:00.000Z'),
                    confirmation_state: 'confirmed',
                    reported_by_account_id: carrierAId,
                    to_holder: { holder_type: 'account', account_id: carrierAId },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T04:00:00.000Z'),
                    confirmation_state: 'reported',
                    reported_by_account_id: carrierAId,
                    from_holder: { holder_type: 'driver', user_id: carrierADriver },
                    to_holder: { holder_type: 'account', account_id: carrierBId },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T05:00:00.000Z'),
                    confirmation_state: 'confirmed',
                    reported_by_account_id: carrierBId,
                    to_holder: { holder_type: 'account', account_id: carrierBId },
                }),
                event('out_for_delivery', {
                    created_at: new Date('2026-05-01T06:00:00.000Z'),
                    reported_by_account_id: carrierBId,
                    to_holder: { holder_type: 'driver', user_id: carrierBDriver },
                }),
                event('delivered', {
                    created_at: new Date('2026-05-01T07:00:00.000Z'),
                    reported_by_account_id: carrierBId,
                    from_holder: { holder_type: 'driver', user_id: carrierBDriver },
                    to_holder: { holder_type: 'recipient' },
                }),
            ];
        }

        // Lazy-admin linked-carrier history: customer driver → A (reported,
        // never confirmed by A admin), A driver dispatch + A driver → B,
        // B confirms, B driver out_for_delivery, delivered.
        function lazyAdminEvents() {
            return [
                event('created', { created_at: new Date('2026-05-01T00:00:00.000Z') }),
                event('picked_up', {
                    created_at: new Date('2026-05-01T01:00:00.000Z'),
                    reported_by_account_id: customerId,
                    to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439301' },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T02:00:00.000Z'),
                    confirmation_state: 'reported',
                    reported_by_account_id: customerId,
                    to_holder: { holder_type: 'account', account_id: carrierAId },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T03:00:00.000Z'),
                    confirmation_state: 'reported',
                    reported_by_account_id: carrierAId,
                    to_holder: { holder_type: 'driver', user_id: carrierADriver },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T04:00:00.000Z'),
                    confirmation_state: 'reported',
                    reported_by_account_id: carrierAId,
                    from_holder: { holder_type: 'driver', user_id: carrierADriver },
                    to_holder: { holder_type: 'account', account_id: carrierBId },
                }),
                event('transferred', {
                    created_at: new Date('2026-05-01T05:00:00.000Z'),
                    confirmation_state: 'confirmed',
                    reported_by_account_id: carrierBId,
                    to_holder: { holder_type: 'account', account_id: carrierBId },
                }),
                event('out_for_delivery', {
                    created_at: new Date('2026-05-01T06:00:00.000Z'),
                    reported_by_account_id: carrierBId,
                    to_holder: { holder_type: 'driver', user_id: carrierBDriver },
                }),
                event('delivered', {
                    created_at: new Date('2026-05-01T07:00:00.000Z'),
                    reported_by_account_id: carrierBId,
                    from_holder: { holder_type: 'driver', user_id: carrierBDriver },
                    to_holder: { holder_type: 'recipient' },
                }),
            ];
        }

        function linkedCarrierShipment(overrides = {}) {
            return shipment({
                current_status: 'delivered',
                current_account_id: carrierBId,
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: carrierAId, status: 'completed' },
                        { index: 1, type: 'account', account_id: carrierBId, status: 'active' },
                    ],
                },
                ...overrides,
            });
        }

        const accountNames = new Map([
            [carrierAId, { id: carrierAId, name: 'Carrier A' }],
            [carrierBId, { id: carrierBId, name: 'Carrier B' }],
        ]);

        function byKeyOf(result) {
            return Object.fromEntries(result.map((entry) => [entry.key, entry]));
        }

        it('public/base timeline carries no context even with driver holders and names available', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                driverNames: new Map([[carrierBDriver, 'Carrier B Driver']]),
                viewer: { accountId: carrierBId, accountType: 'logistics', visibility: 'base' },
            }, 'en');

            expect(result.every((entry) => entry.context === undefined)).toBe(true);
            expect(JSON.stringify(result)).not.toMatch(/Carrier B Driver/);
        });

        it('passing no viewer yields no context', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                driverNames: new Map([[carrierBDriver, 'Carrier B Driver']]),
            }, 'en');

            expect(result.every((entry) => entry.context === undefined)).toBe(true);
        });

        it('Carrier B logistics viewer sees its own driver name on final-mile entries', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                driverNames: new Map([[carrierBDriver, 'Carrier B Driver']]),
                viewer: { accountId: carrierBId, accountType: 'logistics', visibility: 'context' },
            }, 'en');

            const byKey = byKeyOf(result);
            expect(byKey.out_for_delivery.context).toEqual({ driver_name: 'Carrier B Driver' });
            expect(byKey.delivered.context.driver_name).toBe('Carrier B Driver');
        });

        it('Carrier A sees Carrier B as actor_label but never Carrier B driver name', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                // Carrier A's read-side only loaded its own drivers; B's
                // driver name is intentionally absent for an A viewer.
                driverNames: new Map([[carrierADriver, 'Carrier A Driver']]),
                viewer: { accountId: carrierAId, accountType: 'logistics', visibility: 'context' },
            }, 'en');

            const byKey = byKeyOf(result);
            expect(byKey.arrived_at_destination_city.actor_label).toBe('Carrier B');
            expect(byKey.out_for_delivery.context).toBeUndefined();
            expect(byKey.delivered.context).toBeUndefined();
            expect(JSON.stringify(result)).not.toMatch(/Carrier B Driver/);
        });

        it('customer account viewer receives no driver-name context', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                driverNames: new Map([[carrierBDriver, 'Carrier B Driver']]),
                viewer: { accountId: customerId, accountType: 'customer', visibility: 'context' },
            }, 'en');

            expect(result.every((entry) => entry.context === undefined)).toBe(true);
        });

        it('explicit receipt produces receipt_status.key === "confirmed" for the viewer carrier entry', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                driverNames: new Map(),
                viewer: { accountId: carrierAId, accountType: 'logistics', visibility: 'context' },
            }, 'en');

            const handed = byKeyOf(result).handed_to_shipping_partner;
            expect(handed.context.receipt_status).toEqual({
                key: 'confirmed',
                label: 'Receipt confirmed',
            });
            expect(handed.context.inferred_from).toBeUndefined();
        });

        it('lazy-admin continuation produces inferred receipt + driver_action only for the authorized account', () => {
            const asCarrierA = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: lazyAdminEvents(),
                accountNames,
                driverNames: new Map(),
                viewer: { accountId: carrierAId, accountType: 'logistics', visibility: 'context' },
            }, 'en');

            const handedA = byKeyOf(asCarrierA).handed_to_shipping_partner;
            expect(handedA.context.receipt_status.key).toBe('inferred');
            expect(handedA.context.inferred_from.key).toBe('driver_action');

            // Carrier B viewing the same shipment must not see Carrier A's
            // inferred-receipt context on Carrier A's entry.
            const asCarrierB = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: lazyAdminEvents(),
                accountNames,
                driverNames: new Map(),
                viewer: { accountId: carrierBId, accountType: 'logistics', visibility: 'context' },
            }, 'en');
            expect(byKeyOf(asCarrierB).handed_to_shipping_partner.context).toBeUndefined();
            expect(byKeyOf(asCarrierB).arrived_at_destination_city.context.receipt_status.key)
                .toBe('confirmed');
        });

        it('resolves context status labels from backend dictionaries in Arabic', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: lazyAdminEvents(),
                accountNames,
                driverNames: new Map(),
                viewer: { accountId: carrierAId, accountType: 'logistics', visibility: 'context' },
            }, 'ar');

            const handed = byKeyOf(result).handed_to_shipping_partner;
            expect(handed.context.receipt_status.label).toBe('استلام مُستنتَج');
            expect(handed.context.inferred_from.label).toBe('مُستنتَج من إجراء السائق');
        });

        it('never emits raw ids in emitted context', () => {
            const result = buildShipmentTimeline({
                shipment: linkedCarrierShipment(),
                events: explicitReceiptEvents(),
                accountNames,
                driverNames: new Map([[carrierBDriver, 'Carrier B Driver']]),
                viewer: { accountId: carrierBId, accountType: 'logistics', visibility: 'context' },
            }, 'en');

            const serialized = JSON.stringify(result);
            expect(serialized).not.toMatch(/account_id|user_id|reported_by_account_id|initiated_by_user_id/);
            expect(serialized).not.toMatch(new RegExp(carrierBDriver));
            expect(serialized).not.toMatch(new RegExp(carrierBId));
        });
    });

    describe('heading_to_destination_city requires carrier-driver custody', () => {
        const CITY_FROM = '507f1f77bcf86cd799439601';
        const CITY_TO = '507f1f77bcf86cd799439602';
        const carrierAId = '507f1f77bcf86cd799439401';
        const carrierBId = '507f1f77bcf86cd799439402';
        const carrierADriver = '507f1f77bcf86cd799439411';

        function cityShipment(overrides = {}) {
            return shipment({
                from_city_id: CITY_FROM,
                to_city_id: CITY_TO,
                current_status: 'in_transit',
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: carrierAId, status: 'active' }],
                },
                current_account_id: carrierAId,
                ...overrides,
            });
        }

        function headingOf(result) {
            return result.find((entry) => entry.key === 'heading_to_destination_city');
        }

        it('transfer to a carrier account alone does not complete or timestamp heading', () => {
            const result = buildShipmentTimeline({
                shipment: cityShipment(),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', { to_holder: { holder_type: 'account', account_id: carrierAId } }),
                ],
            }, 'en');
            const heading = headingOf(result);
            expect(heading.status).toBe('pending');
            expect(heading.timestamp).toBeUndefined();
        });

        it('admin receipt confirmation alone does not complete heading', () => {
            const result = buildShipmentTimeline({
                shipment: cityShipment(),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', {
                        confirmation_state: 'confirmed',
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'account', account_id: carrierAId },
                    }),
                ],
            }, 'en');
            expect(headingOf(result).status).toBe('pending');
        });

        it('driver-reported handoff to an account does not complete heading', () => {
            const result = buildShipmentTimeline({
                shipment: cityShipment(),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', {
                        reported_by_account_id: carrierAId,
                        from_holder: { holder_type: 'driver', user_id: carrierADriver },
                        to_holder: { holder_type: 'account', account_id: carrierBId },
                    }),
                ],
            }, 'en');
            expect(headingOf(result).status).toBe('pending');
            expect(headingOf(result).timestamp).toBeUndefined();
        });

        it('initial customer/sender pickup does not complete heading', () => {
            // Customer/origin account is NOT a non-cancelled route account
            // hop, so its driver pickup is not carrier-leg custody.
            const customerOriginAccount = '507f1f77bcf86cd799439888';
            const result = buildShipmentTimeline({
                shipment: cityShipment(),
                events: [
                    event('created'),
                    event('picked_up', {
                        reported_by_account_id: customerOriginAccount,
                        to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439777' },
                    }),
                ],
            }, 'en');
            expect(headingOf(result).status).toBe('pending');
            expect(headingOf(result).timestamp).toBeUndefined();
        });

        it('admin/ops-reported carrier-driver pickup completes and timestamps heading', () => {
            const pickedUpAt = new Date('2026-05-01T01:30:00.000Z');
            const result = buildShipmentTimeline({
                shipment: cityShipment({ current_status: 'delivered' }),
                events: [
                    event('created'),
                    // Admin/ops reports the carrier's own driver pickup:
                    // confirmation_state `reported`, reported by the route
                    // carrier account, driver to_holder.
                    event('picked_up', {
                        created_at: pickedUpAt,
                        confirmation_state: 'reported',
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'driver', user_id: carrierADriver },
                    }),
                    event('delivered', { to_holder: { holder_type: 'recipient' } }),
                ],
            }, 'en');
            const heading = headingOf(result);
            expect(heading.status).toBe('completed');
            expect(heading.timestamp).toBe(pickedUpAt.toISOString());
        });

        it('carrier-driver confirmed self-pickup completes and timestamps heading', () => {
            const pickedUpAt = new Date('2026-05-01T01:45:00.000Z');
            const result = buildShipmentTimeline({
                shipment: cityShipment({ current_status: 'delivered' }),
                events: [
                    event('created'),
                    // Carrier driver confirms its own pickup.
                    event('picked_up', {
                        created_at: pickedUpAt,
                        confirmation_state: 'confirmed',
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'driver', user_id: carrierADriver },
                    }),
                    event('delivered', { to_holder: { holder_type: 'recipient' } }),
                ],
            }, 'en');
            const heading = headingOf(result);
            expect(heading.status).toBe('completed');
            expect(heading.timestamp).toBe(pickedUpAt.toISOString());
        });

        it('carrier driver custody after account handoff completes and timestamps heading', () => {
            const carrierDriverAt = new Date('2026-05-01T03:30:00.000Z');
            const result = buildShipmentTimeline({
                shipment: cityShipment({ current_status: 'delivered' }),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', {
                        created_at: new Date('2026-05-01T02:00:00.000Z'),
                        to_holder: { holder_type: 'account', account_id: carrierAId },
                    }),
                    event('transferred', {
                        created_at: carrierDriverAt,
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'driver', user_id: carrierADriver },
                    }),
                    event('delivered', { to_holder: { holder_type: 'recipient' } }),
                ],
            }, 'en');
            const heading = headingOf(result);
            expect(heading.status).toBe('completed');
            expect(heading.timestamp).toBe(carrierDriverAt.toISOString());
        });

        it('out_for_delivery is not the first heading evidence', () => {
            const result = buildShipmentTimeline({
                shipment: cityShipment({ current_status: 'out_for_delivery' }),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', { to_holder: { holder_type: 'account', account_id: carrierAId } }),
                    event('out_for_delivery', {
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'driver', user_id: carrierADriver },
                    }),
                ],
            }, 'en');
            expect(headingOf(result).status).toBe('pending');
            expect(headingOf(result).timestamp).toBeUndefined();
        });

        it('same-city shipments omit heading_to_destination_city and arrived_at_destination_city', () => {
            const result = buildShipmentTimeline({
                shipment: cityShipment({
                    from_city_id: CITY_FROM,
                    to_city_id: CITY_FROM,
                    current_status: 'delivered',
                    route_chain: {
                        hops: [
                            { index: 0, type: 'account', account_id: carrierAId, status: 'completed' },
                            { index: 1, type: 'account', account_id: carrierBId, status: 'active' },
                        ],
                    },
                }),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', { to_holder: { holder_type: 'account', account_id: carrierAId } }),
                    event('transferred', { to_holder: { holder_type: 'account', account_id: carrierBId } }),
                    event('delivered', { to_holder: { holder_type: 'recipient' } }),
                ],
            }, 'en');
            const keys = result.map((entry) => entry.key);
            expect(keys).not.toContain('heading_to_destination_city');
            expect(keys).not.toContain('arrived_at_destination_city');
            expect(keys).toContain('handed_to_shipping_partner');
        });

        it('lazy-admin inferred receipt stays authorized context only and creates no false public heading', () => {
            const buildArgs = (viewer) => ({
                shipment: cityShipment({
                    current_status: 'delivered',
                    current_account_id: carrierAId,
                }),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', {
                        confirmation_state: 'reported',
                        reported_by_account_id: '507f1f77bcf86cd799439888',
                        to_holder: { holder_type: 'account', account_id: carrierAId },
                    }),
                    // Carrier A continues the shipment with its own driver.
                    // This is genuine carrier-driver custody (heading is
                    // legitimately reached) AND the driver action that
                    // makes the unconfirmed receipt "inferred" for an
                    // authorized Carrier A viewer. The inferred receipt
                    // must stay authorized-only and never appear publicly.
                    event('transferred', {
                        confirmation_state: 'reported',
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'driver', user_id: carrierADriver },
                    }),
                    event('delivered', { to_holder: { holder_type: 'recipient' } }),
                ],
                accountNames: new Map([[carrierAId, { id: carrierAId, name: 'Carrier A' }]]),
                ...(viewer ? { viewer } : {}),
            });

            const publicResult = buildShipmentTimeline(buildArgs(null), 'en');
            // The only carrier-driver custody event IS present here, so
            // heading legitimately completes; assert it never carries
            // viewer context publicly.
            const publicHeading = headingOf(publicResult);
            expect(publicHeading.context).toBeUndefined();
            expect(publicResult.every((entry) => entry.context === undefined)).toBe(true);

            const authorized = buildShipmentTimeline(
                buildArgs({ accountId: carrierAId, accountType: 'logistics', visibility: 'context' }),
                'en',
            );
            const handed = authorized.find((e) => e.key === 'handed_to_shipping_partner');
            expect(handed.context.receipt_status.key).toBe('inferred');
            expect(handed.context.inferred_from.key).toBe('driver_action');
        });

        it('emitted heading evidence never leaks driver identifiers publicly', () => {
            const result = buildShipmentTimeline({
                shipment: cityShipment({ current_status: 'delivered' }),
                events: [
                    event('created'),
                    event('picked_up'),
                    event('transferred', { to_holder: { holder_type: 'account', account_id: carrierAId } }),
                    event('transferred', {
                        reported_by_account_id: carrierAId,
                        to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439555' },
                    }),
                    event('delivered', { to_holder: { holder_type: 'recipient' } }),
                ],
                accountNames: new Map([[carrierAId, { id: carrierAId, name: 'Carrier A' }]]),
            }, 'en');
            const serialized = JSON.stringify(result);
            expect(serialized).not.toMatch(/user_id|driver|admin/i);
            expect(serialized).not.toMatch(/account_id|route_chain|reported_by_account_id/);
        });
    });

    it('returns an English baseline timeline when events are empty (projection-only state)', () => {
        const result = buildShipmentTimeline({
            shipment: shipment({ current_status: 'out_for_delivery' }),
            events: [],
        }, 'en');

        expect(result.map((entry) => entry.key)).toEqual([
            'created',
            'picked_up',
            'out_for_delivery',
            'delivered',
        ]);
        expect(result.map((entry) => entry.status)).toEqual([
            'completed',
            'completed',
            'current',
            'pending',
        ]);
        expect(result[2].label).toBe('Out for delivery');
    });
});
