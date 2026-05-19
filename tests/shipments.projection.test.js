// V3 Phase 2B — pure projection unit tests.
//
// These tests exercise the projection module in isolation: no DB,
// no service, no Express. They lock in the happy-path projection
// rules and the explicit non-rules (no account authority from
// non-account holders, no rewriting of route_chain or partner_id,
// etc.).

const { projectShipment } = require('../src/modules/shipments/events/shipments.events.projection');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ORIGIN_ACCOUNT_ID = '507f1f77bcf86cd799439001';
const ROUTE_HOP_ACCOUNT_ID = '507f1f77bcf86cd799439003';
const HANDOFF_ACCOUNT_ID = '507f1f77bcf86cd799439007';
const DRIVER_USER_ID = '507f1f77bcf86cd799439011';
const LOCATION_ID = '507f1f77bcf86cd799439020';
const PARTNER_ID = '507f1f77bcf86cd799439021';
const CONTACT_ID = '507f1f77bcf86cd799439022';

const T0 = new Date('2026-05-01T08:00:00.000Z');
const T1 = new Date('2026-05-01T09:00:00.000Z');
const T2 = new Date('2026-05-01T10:00:00.000Z');
const T3 = new Date('2026-05-01T11:00:00.000Z');
const T4 = new Date('2026-05-01T12:00:00.000Z');

const ORIGIN_ACCOUNT_HOLDER = { holder_type: 'account', account_id: ORIGIN_ACCOUNT_ID };
const HANDOFF_ACCOUNT_HOLDER = { holder_type: 'account', account_id: HANDOFF_ACCOUNT_ID };
const DRIVER_HOLDER = { holder_type: 'driver', user_id: DRIVER_USER_ID };
const LOCATION_HOLDER = { holder_type: 'location', location_id: LOCATION_ID };
const PARTNER_HOLDER = { holder_type: 'partner', partner_id: PARTNER_ID };
const SENDER_HOLDER = { holder_type: 'sender', contact_id: CONTACT_ID };
const RECIPIENT_HOLDER = { holder_type: 'recipient', contact_id: CONTACT_ID };

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        origin_account_id: ORIGIN_ACCOUNT_ID,
        route_chain: {
            hops: [{ index: 0, type: 'account', account_id: ROUTE_HOP_ACCOUNT_ID, status: 'pending' }],
        },
        partner_id: null,
        current_account_id: ORIGIN_ACCOUNT_ID,
        current_status: 'created',
        current_holder: ORIGIN_ACCOUNT_HOLDER,
        last_event_at: null,
        ...overrides,
    };
}

function buildEvent({ sequence_no, event_type, to_holder, from_holder = null, created_at }) {
    return {
        _id: `event-${sequence_no}`,
        shipment_id: SHIPMENT_ID,
        sequence_no,
        event_type,
        from_holder,
        to_holder,
        confirmation_state: 'reported',
        corrects_event_id: null,
        created_at,
    };
}

describe('shipments.events.projection.projectShipment — V3 Phase 2B', () => {
    describe('input contract', () => {
        it('throws when shipment is missing', () => {
            expect(() => projectShipment({ shipment: null, events: [] }))
                .toThrow('projection_shipment_required');
        });

        it('throws when events is not an array', () => {
            expect(() => projectShipment({ shipment: buildShipment(), events: null }))
                .toThrow('projection_events_must_be_array');
        });

        it('returns the shipment baseline when no events are provided', () => {
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: ORIGIN_ACCOUNT_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: null,
            });
            expect(projectShipment({ shipment, events: [] })).toEqual({
                current_status: 'created',
                current_holder: ORIGIN_ACCOUNT_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: null,
            });
        });
    });

    describe('created event', () => {
        // Phase 2B contract: a created-only projection rebuild must
        // match the create-time stored projection. Create persists
        // last_event_at = null, so the projector must NOT overwrite
        // the baseline last_event_at with event.created_at on the
        // `created` event. (Post-create lifecycle events DO set
        // last_event_at — covered by the picked_up / transferred /
        // out_for_delivery / delivered describes below.)
        it('initializes current_holder from to_holder; last_event_at preserved from baseline (matches create-time read model)', () => {
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: null,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: null,
            });
            const events = [
                buildEvent({
                    sequence_no: 1,
                    event_type: 'created',
                    from_holder: null,
                    to_holder: ORIGIN_ACCOUNT_HOLDER,
                    created_at: T0,
                }),
            ];
            expect(projectShipment({ shipment, events })).toEqual({
                current_status: 'created',
                current_holder: expect.objectContaining(ORIGIN_ACCOUNT_HOLDER),
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: null,
            });
        });

        it('preserves a non-null baseline last_event_at across the created event (does not overwrite from event.created_at)', () => {
            // Defensive: even if some prior write left last_event_at
            // populated on the shipment record, the created event must
            // not overwrite it from its own created_at. Only post-create
            // lifecycle events advance last_event_at.
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: null,
                last_event_at: T2,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
            ];
            expect(projectShipment({ shipment, events }).last_event_at).toBe(T2);
        });

        it('a later happy-path event sets last_event_at from THAT event\'s created_at (not the created event)', () => {
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: null,
                last_event_at: null,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: SENDER_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
            ];
            expect(projectShipment({ shipment, events }).last_event_at).toBe(T1);
        });

        it('does not invent current_account_id from the created event (operator-routed baseline wins)', () => {
            // Customer-network-request_pickup creates a shipment whose
            // operator-routed current_account_id is the operator account
            // (different from the to_holder.account_id of the created
            // event, which is the origin account). Projection must NOT
            // overwrite current_account_id from the created event.
            const OPERATOR_ACCOUNT_ID = '507f1f77bcf86cd799439088';
            const shipment = buildShipment({
                current_account_id: OPERATOR_ACCOUNT_ID,
            });
            const events = [
                buildEvent({
                    sequence_no: 1,
                    event_type: 'created',
                    to_holder: ORIGIN_ACCOUNT_HOLDER,
                    created_at: T0,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(OPERATOR_ACCOUNT_ID);
        });
    });

    describe('picked_up event', () => {
        it('moves projection to in_transit and current_holder = to_holder, last_event_at = event.created_at', () => {
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: ORIGIN_ACCOUNT_HOLDER,
                last_event_at: T0,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: SENDER_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T1);
        });

        it('does NOT change current_account_id when to_holder is a driver (driver holders carry no account authority)', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: SENDER_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });

        it('DOES change current_account_id when to_holder is an explicit account holder', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: SENDER_HOLDER,
                    to_holder: HANDOFF_ACCOUNT_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
            expect(projection.current_holder).toMatchObject(HANDOFF_ACCOUNT_HOLDER);
        });
    });

    describe('transferred event', () => {
        it('moves current_holder to to_holder; status = in_transit when not already in last-mile', () => {
            const shipment = buildShipment({ current_status: 'in_transit', current_holder: DRIVER_HOLDER });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: LOCATION_HOLDER,
                    created_at: T2,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(LOCATION_HOLDER);
            expect(projection.last_event_at).toBe(T2);
        });

        it('preserves out_for_delivery status when transferring inside last-mile (driver-to-driver handoff)', () => {
            const shipment = buildShipment({ current_status: 'out_for_delivery', current_holder: DRIVER_HOLDER });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'out_for_delivery', to_holder: DRIVER_HOLDER, created_at: T2 }),
                buildEvent({
                    sequence_no: 4,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: { holder_type: 'driver', user_id: '507f1f77bcf86cd799439012' },
                    created_at: T3,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('out_for_delivery');
        });

        it('does NOT change current_account_id when transferring to a partner holder (partners carry no account authority)', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: PARTNER_HOLDER,
                    created_at: T2,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
            expect(projection.current_holder).toMatchObject(PARTNER_HOLDER);
        });

        // V1 regular partner handoff end-state pin: applying the
        // transfer-to-partner event sequence (created → picked_up →
        // transferred-to-partner) must move current_holder to the
        // partner, preserve current_account_id at the origin, and keep
        // current_status at `in_transit`. Mirrors the manual smoke flow
        // exercised by performTransferToPartnerAction so a future
        // projection-level change cannot silently break the action's
        // expected post-state.
        it('regular partner handoff end-state: current_holder=partner, current_account_id=origin, current_status=in_transit', () => {
            const shipment = buildShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
                partner_id: PARTNER_ID,
                route_chain: { hops: [] },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: PARTNER_HOLDER,
                    created_at: T2,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_holder).toMatchObject({
                holder_type: 'partner',
                partner_id: PARTNER_ID,
            });
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
            expect(projection.current_status).toBe('in_transit');
        });

        it('does NOT change current_account_id when transferring to a location holder', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'transferred',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: LOCATION_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });

        // Slice 3 own-location custody: transfer_to_location records a
        // `transferred` event from a driver holder to a location
        // holder. The projection contract Slice 3 depends on:
        // current_status stays `in_transit`, current_holder becomes the
        // location, and current_account_id is preserved (location
        // holders are non-account holders and never carry account
        // authority).
        it('Slice 3 own-network transfer_to_location: in_transit + driver → location preserves current_account_id, keeps in_transit, sets location holder', () => {
            const shipment = buildShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
                current_status: 'in_transit',
                current_holder: DRIVER_HOLDER,
                route_chain: { hops: [] },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: LOCATION_HOLDER,
                    created_at: T2,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(LOCATION_HOLDER);
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });
    });

    describe('out_for_delivery event', () => {
        it('moves projection to out_for_delivery and current_holder = to_holder', () => {
            const shipment = buildShipment();
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'transferred', to_holder: LOCATION_HOLDER, created_at: T2 }),
                buildEvent({
                    sequence_no: 4,
                    event_type: 'out_for_delivery',
                    from_holder: LOCATION_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T3,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('out_for_delivery');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T3);
        });

        it('does NOT change current_account_id on out_for_delivery to driver', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'out_for_delivery',
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });

        // dispatch_to_driver end-state pin. Mirrors the action's
        // corrected flow: created → picked_up → transferred-to-receiver →
        // receive_from_account (self-transfer with received_at stamp) →
        // dispatch_to_driver (admin/ops hand custody to a driver while
        // preserving in_transit). Status stays in_transit, current_holder
        // becomes the dispatched driver, current_account_id stays at the
        // receiving account (driver to_holder is non-account, so
        // applyAccountResponsibility is a no-op).
        it('dispatch_to_driver end-state: transferred event keeps status=in_transit, current_holder=driver, current_account_id=receiving account', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: HANDOFF_ACCOUNT_HOLDER,
                    created_at: T2,
                }),
                // receive_from_account is recorded as a self-transfer to
                // the receiving account; projection keeps status=in_transit.
                buildEvent({
                    sequence_no: 4,
                    event_type: 'transferred',
                    from_holder: HANDOFF_ACCOUNT_HOLDER,
                    to_holder: HANDOFF_ACCOUNT_HOLDER,
                    created_at: T3,
                }),
                // dispatch_to_driver records a `transferred` event with
                // the dispatched driver as to_holder. Status stays
                // in_transit; only current_holder changes.
                buildEvent({
                    sequence_no: 5,
                    event_type: 'transferred',
                    from_holder: HANDOFF_ACCOUNT_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T4,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });
    });

    // V1 collection_location auto-transition. A confirmed transferred event
    // landing on the final non-cancelled account hop of a collection_location
    // shipment moves status from in_transit to ready_for_collection. Both
    // Path A (active+null receiver hop pre-receive) and Path B (first
    // pending receiver hop pre-receive) hit the same projection rule.
    describe('collection_location final-hop receive auto-transition (Ready for Collection)', () => {
        function buildPickupLocationShipment(overrides = {}) {
            return {
                ...buildShipment(),
                delivery_type: 'collection_location',
                ...overrides,
            };
        }

        it('Path A: confirmed transferred event lands on the final hop → status becomes ready_for_collection', () => {
            // Pre-receive route_chain shape: [ HANDOFF active+null ].
            const shipment = buildPickupLocationShipment({
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HANDOFF_ACCOUNT_ID, status: 'active', received_at: null },
                    ],
                },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported', // sender→receiver reported transfer
                },
                {
                    ...buildEvent({
                        sequence_no: 4,
                        event_type: 'transferred',
                        from_holder: HANDOFF_ACCOUNT_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T3,
                    }),
                    confirmation_state: 'confirmed', // receive_from_account self-transfer
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder).toMatchObject(HANDOFF_ACCOUNT_HOLDER);
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });

        it('Path B: confirmed transferred event lands on the only pending final hop → status becomes ready_for_collection', () => {
            // Pre-receive route_chain shape: [ HANDOFF pending ] (no
            // active hop). The B receiver accepts directly without
            // depending on a prior reported transfer.
            const shipment = buildPickupLocationShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HANDOFF_ACCOUNT_ID, status: 'pending', received_at: null },
                    ],
                },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: HANDOFF_ACCOUNT_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'confirmed',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder).toMatchObject(HANDOFF_ACCOUNT_HOLDER);
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });

        it('non-final hop receive (downstream pending hop exists) keeps status=in_transit', () => {
            const downstreamAccountId = '507f1f77bcf86cd799439902';
            const downstreamHolder = { holder_type: 'account', account_id: downstreamAccountId };
            const shipment = buildPickupLocationShipment({
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HANDOFF_ACCOUNT_ID, status: 'active', received_at: null },
                        { index: 1, type: 'account', account_id: downstreamAccountId, status: 'pending', received_at: null },
                    ],
                },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported',
                },
                {
                    ...buildEvent({
                        sequence_no: 4,
                        event_type: 'transferred',
                        from_holder: HANDOFF_ACCOUNT_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T3,
                    }),
                    confirmation_state: 'confirmed',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(HANDOFF_ACCOUNT_HOLDER);
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
            // route_chain projection contract: route_chain is NOT in the
            // projected fields, so this test does not assert anything
            // about hop received_at — that's stamped via the
            // afterProjectionWrite hook in the orchestrator.
        });

        it('to_address final-hop confirmed receive does NOT auto-transition (status stays in_transit)', () => {
            // Same shape as Path A, but delivery_type is to_address —
            // the auto-transition is gated on collection_location.
            const shipment = {
                ...buildShipment(),
                delivery_type: 'to_address',
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HANDOFF_ACCOUNT_ID, status: 'active', received_at: null },
                    ],
                },
            };
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported',
                },
                {
                    ...buildEvent({
                        sequence_no: 4,
                        event_type: 'transferred',
                        from_holder: HANDOFF_ACCOUNT_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T3,
                    }),
                    confirmation_state: 'confirmed',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
        });

        it('A reports a transfer to the final collection_location account (reported transferred event) → status becomes ready_for_collection', () => {
            // The corrected V1 product rule: A's reported handover to
            // the final collection_location account advances status to
            // ready_for_collection immediately. The system must NOT show
            // in_transit while the parcel is at (or being handed over
            // to) the final collection-location account. B's confirmed
            // receipt later preserves ready_for_collection.
            const shipment = buildPickupLocationShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HANDOFF_ACCOUNT_ID, status: 'pending', received_at: null },
                    ],
                },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported', // transfer_to_account
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder).toMatchObject(HANDOFF_ACCOUNT_HOLDER);
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });

        it('B confirms receipt after A reported final handover → status remains ready_for_collection (no downgrade)', () => {
            // Sequence: A reports transfer (status → ready_for_collection),
            // then B confirms receipt (self-transfer, confirmed). The
            // collection_location rule fires again with the same final-hop
            // predicate, so ready_for_collection is preserved.
            const shipment = buildPickupLocationShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HANDOFF_ACCOUNT_ID, status: 'pending', received_at: null },
                    ],
                },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported',
                },
                {
                    ...buildEvent({
                        sequence_no: 4,
                        event_type: 'transferred',
                        from_holder: HANDOFF_ACCOUNT_HOLDER,
                        to_holder: HANDOFF_ACCOUNT_HOLDER,
                        created_at: T3,
                    }),
                    confirmation_state: 'confirmed', // receive_from_account
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('ready_for_collection');
        });
    });

    // Collection-location collection close-out for the location-holder shape.
    // After `transfer_to_location` records a transferred event whose
    // `to_holder` is the shipment's predetermined `collection_location_id`,
    // status moves to `ready_for_collection` so admin/ops surface
    // `confirm_collection`. Mirrors the account-holder branch above.
    describe('collection_location transfer-to-location close-out (Ready for Collection on location holder)', () => {
        function buildPickupLocationShipment(overrides = {}) {
            return {
                ...buildShipment(),
                delivery_type: 'collection_location',
                collection_location_id: LOCATION_ID,
                ...overrides,
            };
        }

        it('collection_location transferred to matching collection_location_id location holder → ready_for_collection', () => {
            const shipment = buildPickupLocationShipment({
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: { hops: [] },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: LOCATION_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder.holder_type).toBe('location');
            expect(projection.current_holder.location_id).toBe(LOCATION_ID);
            // current_account_id is preserved — location holder does not
            // carry account authority and applyAccountResponsibility is a
            // no-op for non-account to_holders.
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });

        it('collection_location with confirmed transferred event to matching location → ready_for_collection', () => {
            const shipment = buildPickupLocationShipment({
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: { hops: [] },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: LOCATION_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'confirmed',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder).toMatchObject(LOCATION_HOLDER);
        });

        it('collection_location transferred to a NON-matching location id stays in_transit', () => {
            const otherLocationId = '507f1f77bcf86cd799439099';
            const shipment = buildPickupLocationShipment({
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                collection_location_id: LOCATION_ID,
                route_chain: { hops: [] },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: { holder_type: 'location', location_id: otherLocationId },
                        created_at: T2,
                    }),
                    confirmation_state: 'reported',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder.location_id).toBe(otherLocationId);
        });

        it('to_address transferred to a location holder stays in_transit (delivery_type gate)', () => {
            const shipment = {
                ...buildShipment(),
                delivery_type: 'to_address',
                collection_location_id: LOCATION_ID,
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: { hops: [] },
            };
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: LOCATION_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'reported',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
        });
    });

    // Off-platform partner collection target. A transferred event whose
    // `to_holder` is the partner equal to the shipment's recipient
    // `collection_partner_id`, AND that partner is the route's terminal
    // target, moves status to `ready_for_collection`. The off-platform
    // partner is a custody point, not an account: account responsibility
    // stays with the controlling account. Mirrors the account/location
    // collection branches.
    describe('collection_partner transfer-to-partner close-out (Ready for Collection on partner holder)', () => {
        function buildPartnerCollectionShipment(overrides = {}) {
            return {
                ...buildShipment(),
                delivery_type: 'collection_location',
                collection_partner_id: PARTNER_ID,
                current_account_id: HANDOFF_ACCOUNT_ID,
                current_status: 'in_transit',
                route_chain: {
                    hops: [{ index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active' }],
                },
                ...overrides,
            };
        }

        function partnerTransferEvents(toHolder, confirmation_state = 'reported') {
            return [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: toHolder,
                        created_at: T2,
                    }),
                    confirmation_state,
                },
            ];
        }

        it('transferred to the matching terminal collection_partner_id partner → ready_for_collection', () => {
            const shipment = buildPartnerCollectionShipment();
            const projection = projectShipment({ shipment, events: partnerTransferEvents(PARTNER_HOLDER) });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder.holder_type).toBe('partner');
            expect(projection.current_holder.partner_id).toBe(PARTNER_ID);
            // current_account_id is preserved — a partner holder carries
            // no account authority.
            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });

        it('confirmed transferred to the matching terminal partner → ready_for_collection', () => {
            const shipment = buildPartnerCollectionShipment();
            const projection = projectShipment({
                shipment,
                events: partnerTransferEvents(PARTNER_HOLDER, 'confirmed'),
            });
            expect(projection.current_status).toBe('ready_for_collection');
            expect(projection.current_holder).toMatchObject(PARTNER_HOLDER);
        });

        it('transferred to a NON-matching partner stays in_transit', () => {
            const otherPartnerId = '507f1f77bcf86cd799439098';
            const shipment = buildPartnerCollectionShipment({
                route_chain: {
                    hops: [{ index: 0, type: 'partner', partner_id: otherPartnerId, status: 'active' }],
                },
            });
            const projection = projectShipment({
                shipment,
                events: partnerTransferEvents({ holder_type: 'partner', partner_id: otherPartnerId }),
            });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder.partner_id).toBe(otherPartnerId);
        });

        it('transferred to an intermediate (non-final) partner stays in_transit', () => {
            const shipment = buildPartnerCollectionShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active' },
                        { index: 1, type: 'account', account_id: ROUTE_HOP_ACCOUNT_ID, status: 'pending' },
                    ],
                },
            });
            const projection = projectShipment({ shipment, events: partnerTransferEvents(PARTNER_HOLDER) });
            expect(projection.current_status).toBe('in_transit');
        });

        // Equivalence with the eligibility terminal-partner predicate:
        // a later pending non-account hop (location or a different
        // partner) after the active partner also makes it non-terminal,
        // so projection must NOT advance to ready_for_collection.
        it('transferred to a partner with a later pending location hop stays in_transit', () => {
            const shipment = buildPartnerCollectionShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active' },
                        { index: 1, type: 'location', account_id: ROUTE_HOP_ACCOUNT_ID, location_id: LOCATION_ID, status: 'pending' },
                    ],
                },
            });
            const projection = projectShipment({ shipment, events: partnerTransferEvents(PARTNER_HOLDER) });
            expect(projection.current_status).toBe('in_transit');
        });

        it('transferred to a partner with a later pending different partner hop stays in_transit', () => {
            const shipment = buildPartnerCollectionShipment({
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'active' },
                        { index: 1, type: 'partner', partner_id: '507f1f77bcf86cd799439097', status: 'pending' },
                    ],
                },
            });
            const projection = projectShipment({ shipment, events: partnerTransferEvents(PARTNER_HOLDER) });
            expect(projection.current_status).toBe('in_transit');
        });

        it('to_address transferred to the partner holder stays in_transit (delivery_type gate)', () => {
            const shipment = buildPartnerCollectionShipment({ delivery_type: 'to_address' });
            const projection = projectShipment({ shipment, events: partnerTransferEvents(PARTNER_HOLDER) });
            expect(projection.current_status).toBe('in_transit');
        });

        it('partner holder with no collection_partner_id set stays in_transit (regular partner outcome unchanged)', () => {
            const shipment = buildPartnerCollectionShipment({ collection_partner_id: null });
            const projection = projectShipment({ shipment, events: partnerTransferEvents(PARTNER_HOLDER) });
            expect(projection.current_status).toBe('in_transit');
        });
    });

    describe('delivered event', () => {
        it('moves projection to delivered and current_holder = recipient (to_holder)', () => {
            const shipment = buildShipment();
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'out_for_delivery', to_holder: DRIVER_HOLDER, created_at: T2 }),
                buildEvent({
                    sequence_no: 4,
                    event_type: 'delivered',
                    from_holder: DRIVER_HOLDER,
                    to_holder: RECIPIENT_HOLDER,
                    created_at: T3,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('delivered');
            expect(projection.current_holder).toMatchObject(RECIPIENT_HOLDER);
            expect(projection.last_event_at).toBe(T3);
        });

        it('does NOT change current_account_id on delivered (recipient is a person, not an account)', () => {
            const shipment = buildShipment({ current_account_id: ORIGIN_ACCOUNT_ID });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'delivered',
                    to_holder: RECIPIENT_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });

        // Slice 2 own-network terminal action: confirm_collection records
        // a `delivered` event from a collection_location shipment in
        // ready_for_collection. Even when current_account_id has moved to
        // the receiver/final-collection-location account, the delivered
        // event must preserve that current_account_id and move
        // current_holder to the recipient. Pins the projection contract
        // that the confirm_collection terminal path depends on.
        it('own-network collection-location delivered from ready_for_collection preserves current_account_id and sets current_holder to recipient', () => {
            const PICKUP_ACCOUNT_ID = HANDOFF_ACCOUNT_ID;
            const PICKUP_ACCOUNT_HOLDER = { holder_type: 'account', account_id: PICKUP_ACCOUNT_ID };
            const shipment = buildShipment({
                delivery_type: 'collection_location',
                origin_account_id: ORIGIN_ACCOUNT_ID,
                current_account_id: PICKUP_ACCOUNT_ID,
                current_status: 'ready_for_collection',
                current_holder: PICKUP_ACCOUNT_HOLDER,
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: PICKUP_ACCOUNT_ID, status: 'active', received_at: T2 }],
                },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'transferred', from_holder: ORIGIN_ACCOUNT_HOLDER, to_holder: PICKUP_ACCOUNT_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'delivered',
                    from_holder: PICKUP_ACCOUNT_HOLDER,
                    to_holder: RECIPIENT_HOLDER,
                    created_at: T2,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('delivered');
            expect(projection.current_holder).toMatchObject(RECIPIENT_HOLDER);
            expect(projection.current_account_id).toBe(PICKUP_ACCOUNT_ID);
        });

        // Slice 1 own-network terminal action: confirm_delivery records a
        // `delivered` event whose to_holder is the recipient. The
        // projection contract this slice depends on is that, even when
        // the active account is the same as origin and current
        // (own-network), a delivered event preserves current_account_id
        // and moves current_holder to the recipient holder. This is the
        // explicit "own-network preserves current_account_id" pin.
        it('own-network delivered (origin === current === A) preserves current_account_id and sets current_holder to recipient', () => {
            const shipment = buildShipment({
                origin_account_id: ORIGIN_ACCOUNT_ID,
                current_account_id: ORIGIN_ACCOUNT_ID,
                current_status: 'out_for_delivery',
                current_holder: DRIVER_HOLDER,
                route_chain: { hops: [] },
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'out_for_delivery', to_holder: DRIVER_HOLDER, created_at: T2 }),
                buildEvent({
                    sequence_no: 4,
                    event_type: 'delivered',
                    from_holder: DRIVER_HOLDER,
                    to_holder: RECIPIENT_HOLDER,
                    created_at: T3,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('delivered');
            expect(projection.current_holder).toMatchObject(RECIPIENT_HOLDER);
            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });
    });

    describe('full happy-path lifecycle', () => {
        it('walks created → picked_up → transferred → out_for_delivery → delivered', () => {
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: ORIGIN_ACCOUNT_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: null,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'transferred', to_holder: LOCATION_HOLDER, created_at: T2 }),
                buildEvent({ sequence_no: 4, event_type: 'out_for_delivery', to_holder: DRIVER_HOLDER, created_at: T3 }),
                buildEvent({ sequence_no: 5, event_type: 'delivered', to_holder: RECIPIENT_HOLDER, created_at: T4 }),
            ];
            expect(projectShipment({ shipment, events })).toEqual({
                current_status: 'delivered',
                current_holder: expect.objectContaining(RECIPIENT_HOLDER),
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: T4,
            });
        });
    });

    describe('determinism + ordering', () => {
        it('applies events by sequence_no, not array order', () => {
            const shipment = buildShipment();
            const orderedExpectation = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'delivered', to_holder: RECIPIENT_HOLDER, created_at: T2 }),
            ];
            const shuffled = [orderedExpectation[2], orderedExpectation[0], orderedExpectation[1]];

            const fromOrdered = projectShipment({ shipment, events: orderedExpectation });
            const fromShuffled = projectShipment({ shipment, events: shuffled });
            expect(fromShuffled).toEqual(fromOrdered);
            expect(fromShuffled.current_status).toBe('delivered');
            expect(fromShuffled.current_holder).toMatchObject(RECIPIENT_HOLDER);
            expect(fromShuffled.last_event_at).toBe(T2);
        });

        it('is deterministic: repeated calls with the same input return the same result', () => {
            const shipment = buildShipment();
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
            ];
            const a = projectShipment({ shipment, events });
            const b = projectShipment({ shipment, events });
            expect(a).toEqual(b);
        });
    });

    describe('non-rules — projection does NOT touch these fields', () => {
        it('never returns origin_account_id, route_chain, or partner_id in its output', () => {
            const shipment = buildShipment({
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ROUTE_HOP_ACCOUNT_ID, status: 'pending' }],
                },
                partner_id: null,
                current_account_id: ORIGIN_ACCOUNT_ID,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'transferred', to_holder: PARTNER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'delivered', to_holder: RECIPIENT_HOLDER, created_at: T2 }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection).toEqual({
                current_status: 'delivered',
                current_holder: expect.objectContaining(RECIPIENT_HOLDER),
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: T2,
            });
            // route_chain and partner_id are explicit routing decisions —
            // generic event projection never derives or rewrites them.
            // planned_account_id is retired and must never appear.
            expect(projection).not.toHaveProperty('planned_account_id');
            expect(projection).not.toHaveProperty('route_chain');
            expect(projection).not.toHaveProperty('partner_id');
            expect(projection).not.toHaveProperty('origin_account_id');
            expect(projection).not.toHaveProperty('sender');
            expect(projection).not.toHaveProperty('recipient');
        });

        it('skips out-of-scope event types (delivery_failed, returned, corrected, disputed) — projection unchanged by them', () => {
            const shipment = buildShipment({ current_status: 'in_transit', current_holder: DRIVER_HOLDER, last_event_at: T0 });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                // Each of these is a no-op for Phase 2B.
                buildEvent({ sequence_no: 3, event_type: 'delivery_failed', to_holder: LOCATION_HOLDER, created_at: T2 }),
                buildEvent({ sequence_no: 4, event_type: 'returned', to_holder: SENDER_HOLDER, created_at: T3 }),
                buildEvent({ sequence_no: 5, event_type: 'corrected', to_holder: RECIPIENT_HOLDER, created_at: T4 }),
            ];
            const projection = projectShipment({ shipment, events });
            // Projection landed on the picked_up state and stayed there.
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T1);
        });
    });

    // Phase 2B contract: only events with confirmation_state ∈
    // { reported, confirmed } advance projection. The command path
    // already rejects deferred values when recording, but the pure
    // projection engine defends the event-log contract independently —
    // a stored event with a deferred state is silently skipped here.
    describe('confirmation_state — only reported/confirmed advance projection', () => {
        function buildAdvancingBaselineEvents() {
            return [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
            ];
        }

        function baselineShipment() {
            return buildShipment({
                current_status: 'created',
                current_holder: ORIGIN_ACCOUNT_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: null,
            });
        }

        it('rejected picked_up does NOT move status/holder/last_event_at', () => {
            const events = [
                ...buildAdvancingBaselineEvents(),
                {
                    ...buildEvent({
                        sequence_no: 2,
                        event_type: 'picked_up',
                        from_holder: SENDER_HOLDER,
                        to_holder: DRIVER_HOLDER,
                        created_at: T1,
                    }),
                    confirmation_state: 'rejected',
                },
            ];
            const projection = projectShipment({ shipment: baselineShipment(), events });
            expect(projection.current_status).toBe('created');
            expect(projection.current_holder).toMatchObject(ORIGIN_ACCOUNT_HOLDER);
            expect(projection.last_event_at).toBeNull();
        });

        it('corrected transferred does NOT move status/holder/last_event_at', () => {
            const shipment = buildShipment({
                current_status: 'in_transit',
                current_holder: DRIVER_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: T1,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: SENDER_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
                {
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: LOCATION_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'corrected',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('in_transit');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T1);
        });

        it('disputed delivered does NOT move status/holder/last_event_at', () => {
            const shipment = buildShipment({
                current_status: 'out_for_delivery',
                current_holder: DRIVER_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: T2,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({ sequence_no: 3, event_type: 'out_for_delivery', to_holder: DRIVER_HOLDER, created_at: T2 }),
                {
                    ...buildEvent({
                        sequence_no: 4,
                        event_type: 'delivered',
                        from_holder: DRIVER_HOLDER,
                        to_holder: RECIPIENT_HOLDER,
                        created_at: T3,
                    }),
                    confirmation_state: 'disputed',
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('out_for_delivery');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T2);
        });

        // Positive control — make the matrix complete and prove the
        // skip rule isn't accidentally over-broad.
        it.each([['reported'], ['confirmed']])(
            'positive control: confirmation_state=%s STILL advances projection',
            (advancingState) => {
                const events = [
                    ...buildAdvancingBaselineEvents(),
                    {
                        ...buildEvent({
                            sequence_no: 2,
                            event_type: 'picked_up',
                            from_holder: SENDER_HOLDER,
                            to_holder: DRIVER_HOLDER,
                            created_at: T1,
                        }),
                        confirmation_state: advancingState,
                    },
                ];
                const projection = projectShipment({ shipment: baselineShipment(), events });
                expect(projection.current_status).toBe('in_transit');
                expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
                expect(projection.last_event_at).toBe(T1);
            },
        );

        it('skips a deferred event in the middle but applies surrounding accepted events deterministically', () => {
            const events = [
                ...buildAdvancingBaselineEvents(),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: SENDER_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
                {
                    // Deferred middle event — must NOT move projection.
                    ...buildEvent({
                        sequence_no: 3,
                        event_type: 'transferred',
                        from_holder: DRIVER_HOLDER,
                        to_holder: PARTNER_HOLDER,
                        created_at: T2,
                    }),
                    confirmation_state: 'rejected',
                },
                buildEvent({
                    sequence_no: 4,
                    event_type: 'out_for_delivery',
                    from_holder: DRIVER_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T3,
                }),
            ];
            const projection = projectShipment({ shipment: baselineShipment(), events });
            // Skipping the rejected transferred means the holder stays
            // at DRIVER_HOLDER from picked_up — NOT PARTNER_HOLDER —
            // and out_for_delivery then advances correctly.
            expect(projection.current_status).toBe('out_for_delivery');
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T3);
        });
    });

    // Optional residual coverage: out_for_delivery without to_holder
    // (Phase 2A validation requires to_holder so this is a defensive
    // projector test only — it locks the matrix rule "If `to_holder`
    // exists, current_holder becomes `to_holder`. If no
    // custody-changing `to_holder` is present ... preserve the
    // previous holder.")
    describe('out_for_delivery without to_holder (defensive)', () => {
        it('preserves the prior current_holder when the event has no to_holder', () => {
            const shipment = buildShipment({
                current_status: 'in_transit',
                current_holder: DRIVER_HOLDER,
                current_account_id: ORIGIN_ACCOUNT_ID,
                last_event_at: T1,
            });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'picked_up', to_holder: DRIVER_HOLDER, created_at: T1 }),
                buildEvent({
                    sequence_no: 3,
                    event_type: 'out_for_delivery',
                    from_holder: DRIVER_HOLDER,
                    to_holder: null,
                    created_at: T2,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_status).toBe('out_for_delivery');
            // Holder preserved from the prior accepted event.
            expect(projection.current_holder).toMatchObject(DRIVER_HOLDER);
            expect(projection.last_event_at).toBe(T2);
        });
    });

    describe('current_holder.acquired_at stamping (Phase 2B contract)', () => {
        // The shipments collection's currentHolderSchema requires
        // acquired_at on every persisted holder. The shipment_events
        // holder rows do not carry that field (their schema is intentionally
        // smaller). The projection bridges the two by stamping the holder
        // with the event's created_at when projecting it onto the shipment.
        it('stamps acquired_at = event.created_at on the projected current_holder', () => {
            const shipment = buildShipment({ current_status: 'created' });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_holder.acquired_at).toEqual(T1);
        });

        it('stamps acquired_at on each transition (handover then out_for_delivery then delivered)', () => {
            const shipment = buildShipment({ current_status: 'in_transit', current_holder: DRIVER_HOLDER });
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({ sequence_no: 2, event_type: 'transferred', to_holder: LOCATION_HOLDER, created_at: T2 }),
                buildEvent({ sequence_no: 3, event_type: 'out_for_delivery', to_holder: DRIVER_HOLDER, created_at: T3 }),
                buildEvent({ sequence_no: 4, event_type: 'delivered', to_holder: RECIPIENT_HOLDER, created_at: T4 }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_holder.holder_type).toBe('recipient');
            expect(projection.current_holder.acquired_at).toEqual(T4);
        });

        it('preserves a holder-supplied acquired_at over event.created_at (idempotent)', () => {
            // If the event holder already carries acquired_at (e.g.
            // an internal flow stamped it), the projection MUST NOT
            // overwrite it from event.created_at — that's the
            // baseline-init invariant.
            const shipment = buildShipment({ current_status: 'created' });
            const PRE_STAMPED = { ...DRIVER_HOLDER, acquired_at: T0 };
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: PRE_STAMPED,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_holder.acquired_at).toEqual(T0);
        });

        it('falls back to fallbackHolder.acquired_at when event.created_at is missing (deterministic, no wall clock)', () => {
            // Malformed/legacy stored event without created_at. The
            // projection MUST stay deterministic — it walks the chain
            // (event.created_at → fallback holder.acquired_at) without
            // ever reaching for `new Date()`.
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: { ...ORIGIN_ACCOUNT_HOLDER, acquired_at: T0 },
            });
            const events = [
                {
                    _id: 'event-1',
                    shipment_id: SHIPMENT_ID,
                    sequence_no: 1,
                    event_type: 'created',
                    from_holder: null,
                    to_holder: ORIGIN_ACCOUNT_HOLDER,
                    confirmation_state: 'reported',
                    corrects_event_id: null,
                    // created_at intentionally absent
                },
                {
                    _id: 'event-2',
                    shipment_id: SHIPMENT_ID,
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    confirmation_state: 'reported',
                    corrects_event_id: null,
                    // created_at intentionally absent
                },
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_holder.holder_type).toBe('driver');
            // Falls back to the prior holder's acquired_at (T0), not to
            // wall-clock time.
            expect(projection.current_holder.acquired_at).toEqual(T0);
        });

        it('repeated projection over the same inputs returns the same acquired_at (no wall-clock drift)', () => {
            // Deterministic rebuild contract: running projectShipment
            // multiple times against the same shipment + events must
            // produce structurally identical projections — including the
            // current_holder.acquired_at value. Even when the chain
            // resolves to the fallback holder branch, repeated calls
            // observe the same value because there is no wall-clock
            // call anywhere in the helper.
            const shipment = buildShipment({
                current_status: 'created',
                current_holder: { ...ORIGIN_ACCOUNT_HOLDER, acquired_at: T0 },
            });
            const eventsWithCreatedAt = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
            ];
            const a = projectShipment({ shipment, events: eventsWithCreatedAt });
            const b = projectShipment({ shipment, events: eventsWithCreatedAt });
            expect(a.current_holder.acquired_at).toEqual(b.current_holder.acquired_at);
            expect(a.current_holder.acquired_at).toEqual(T1);

            // Same property holds when events lack created_at and the
            // fallback chain runs.
            const eventsWithoutCreatedAt = eventsWithCreatedAt.map(({ created_at: _omit, ...rest }) => rest);
            const c = projectShipment({ shipment, events: eventsWithoutCreatedAt });
            const d = projectShipment({ shipment, events: eventsWithoutCreatedAt });
            expect(c.current_holder.acquired_at).toEqual(d.current_holder.acquired_at);
            expect(c.current_holder.acquired_at).toEqual(T0);
        });

        it('handles a Mongoose-document-like to_holder with toObject()', () => {
            const shipment = buildShipment({ current_status: 'created' });
            const toHolderDoc = {
                holder_type: 'driver',
                user_id: DRIVER_USER_ID,
                toObject() {
                    return { holder_type: 'driver', user_id: DRIVER_USER_ID };
                },
            };
            const events = [
                buildEvent({ sequence_no: 1, event_type: 'created', to_holder: ORIGIN_ACCOUNT_HOLDER, created_at: T0 }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'picked_up',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: toHolderDoc,
                    created_at: T1,
                }),
            ];
            const projection = projectShipment({ shipment, events });
            expect(projection.current_holder.holder_type).toBe('driver');
            expect(projection.current_holder.user_id).toBe(DRIVER_USER_ID);
            expect(projection.current_holder.acquired_at).toEqual(T1);
            // toObject() returned a plain copy — the toObject method
            // itself MUST NOT have been carried into the projected
            // holder.
            expect(typeof projection.current_holder.toObject).toBe('undefined');
        });
    });

    describe('typed account-hop preservation', () => {
        it('does not mutate the source shipment route_chain when projecting (typed `type` field survives)', () => {
            const HOP_A = '507f1f77bcf86cd799430101';
            const HOP_B = '507f1f77bcf86cd799430102';
            const hopAt1 = T1;
            const shipment = buildShipment({
                current_account_id: HOP_B,
                current_holder: { holder_type: 'account', account_id: HOP_B },
                current_status: 'in_transit',
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: HOP_A, status: 'completed', received_at: hopAt1 },
                        { index: 1, type: 'account', account_id: HOP_B, status: 'active', received_at: null },
                    ],
                },
            });
            const hopsRef = shipment.route_chain.hops;
            const hop0Ref = shipment.route_chain.hops[0];
            const hop1Ref = shipment.route_chain.hops[1];
            projectShipment({ shipment, events: [] });
            // The projection does not own route_chain; the source hops
            // (including their `type: 'account'` discriminator) must
            // remain reference-identical and field-identical.
            expect(shipment.route_chain.hops).toBe(hopsRef);
            expect(shipment.route_chain.hops[0]).toBe(hop0Ref);
            expect(shipment.route_chain.hops[1]).toBe(hop1Ref);
            expect(shipment.route_chain.hops[0]).toEqual({
                index: 0,
                type: 'account',
                account_id: HOP_A,
                status: 'completed',
                received_at: hopAt1,
            });
            expect(shipment.route_chain.hops[1]).toEqual({
                index: 1,
                type: 'account',
                account_id: HOP_B,
                status: 'active',
                received_at: null,
            });
        });

        it('account-holder transferred events move current_account_id; non-account holder events do not', () => {
            const HOP_B = '507f1f77bcf86cd799430102';
            const partnerHolder = { holder_type: 'partner', partner_id: PARTNER_ID };
            const accountHolderB = { holder_type: 'account', account_id: HOP_B };
            const shipment = buildShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
                current_holder: ORIGIN_ACCOUNT_HOLDER,
                current_status: 'in_transit',
            });

            // Partner-holder transferred event does not move
            // current_account_id (partner holders do not grant account
            // responsibility).
            const events = [
                buildEvent({
                    sequence_no: 1,
                    event_type: 'picked_up',
                    from_holder: ORIGIN_ACCOUNT_HOLDER,
                    to_holder: DRIVER_HOLDER,
                    created_at: T1,
                }),
                buildEvent({
                    sequence_no: 2,
                    event_type: 'transferred',
                    from_holder: DRIVER_HOLDER,
                    to_holder: partnerHolder,
                    created_at: T2,
                }),
            ];
            const afterPartner = projectShipment({ shipment, events });
            expect(afterPartner.current_account_id).toBe(ORIGIN_ACCOUNT_ID);

            // A subsequent account-holder transferred event DOES move
            // current_account_id to that account.
            const eventsWithAccountTransfer = events.concat(
                buildEvent({
                    sequence_no: 3,
                    event_type: 'transferred',
                    from_holder: partnerHolder,
                    to_holder: accountHolderB,
                    created_at: T2,
                })
            );
            const afterAccount = projectShipment({
                shipment,
                events: eventsWithAccountTransfer,
            });
            expect(afterAccount.current_account_id).toBe(HOP_B);
        });
    });
});
