// V3 Phase 2A + 2B — service-level tests for recordShipmentEvent.
//
// These tests cover the command boundary AND the projection wiring
// added in Phase 2B:
//   - account standing via origin / current / non-cancelled route-chain hops
//   - happy-path event types and confirmation states
//   - holder shape rules (incl. sender/recipient authority rejection)
//   - exactly one event row appended per accepted command
//   - sequence allocation + duplicate-key retry
//   - Phase 2B: projection recompute + persist in the same transaction;
//     return shape is { event, projection }
//   - Phase 2B: failure paths (validation, no-standing, sequence
//     conflict) do NOT persist projection.

const mongoose = require('mongoose');

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentAssignment: jest.fn(),
    // Phase 2A boundary mock — the deprecated custody-transfer helper.
    // Phase 2B's projection write does NOT go through this method;
    // existing assertions that it was NOT called still hold.
    updateShipmentCustodyTransfer: jest.fn(),
    // Phase 2B projection persistence — session-aware allowlist write.
    updateShipmentProjection: jest.fn(),
    listShipments: jest.fn(),
    createShipment: jest.fn(),
    existsByTrackingId: jest.fn(),
    findByTrackingId: jest.fn(),
}));

jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    createShipmentEvent: jest.fn(),
    getNextSequenceNo: jest.fn(),
    findByShipmentId: jest.fn(),
}));

// Phase 2A1: location ownership is resolved server-side. Mock the
// locations repository so we can drive the resolution outcome
// deterministically (returning a location that belongs to a specific
// account, returning null, or throwing).
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/events/shipments.events.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ORIGIN_ACCOUNT_ID = '507f1f77bcf86cd799439001';
const CURRENT_ACCOUNT_ID = '507f1f77bcf86cd799439002';
// Route-chain hop accounts. Pending/active/completed hops grant standing;
// cancelled hops do not. partner_id never grants standing.
const HOP_PENDING_ID = '507f1f77bcf86cd799439003';
const HOP_ACTIVE_ID = '507f1f77bcf86cd799439004';
const HOP_COMPLETED_ID = '507f1f77bcf86cd799439005';
const HOP_CANCELLED_ID = '507f1f77bcf86cd799439006';
const UNRELATED_ACCOUNT_ID = '507f1f77bcf86cd799439999';
const USER_ID = '507f1f77bcf86cd799439010';
const DRIVER_USER_ID = '507f1f77bcf86cd799439011';
const LOCATION_ID = '507f1f77bcf86cd799439020';
const PARTNER_ID = '507f1f77bcf86cd799439021';
const CONTACT_ID = '507f1f77bcf86cd799439022';

const ACCOUNT_HOLDER = { holder_type: 'account', account_id: ORIGIN_ACCOUNT_ID };
const DRIVER_HOLDER = { holder_type: 'driver', user_id: DRIVER_USER_ID };
const LOCATION_HOLDER = { holder_type: 'location', location_id: LOCATION_ID };
const PARTNER_HOLDER = { holder_type: 'partner', partner_id: PARTNER_ID };
const SENDER_HOLDER = { holder_type: 'sender', contact_id: CONTACT_ID };
const RECIPIENT_HOLDER = { holder_type: 'recipient', contact_id: CONTACT_ID };

function buildShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        origin_account_id: ORIGIN_ACCOUNT_ID,
        current_account_id: CURRENT_ACCOUNT_ID,
        // Default route_chain mixes statuses so standing-source tests
        // can pick any hop status. partner_id is set but never grants
        // standing.
        route_chain: {
            hops: [
                { index: 0, type: 'account', account_id: HOP_COMPLETED_ID, status: 'completed' },
                { index: 1, type: 'account', account_id: HOP_ACTIVE_ID, status: 'active' },
                { index: 2, type: 'account', account_id: HOP_PENDING_ID, status: 'pending' },
                { index: 3, type: 'account', account_id: HOP_CANCELLED_ID, status: 'cancelled' },
            ],
        },
        partner_id: PARTNER_ID,
        current_status: 'in_transit',
        current_holder: { holder_type: 'account', account_id: ORIGIN_ACCOUNT_ID },
        ...overrides,
    };
}

function buildContext(accountId = ORIGIN_ACCOUNT_ID) {
    return {
        account: { _id: accountId, account_type: 'logistics', is_active: true },
        initiated_by_user_id: USER_ID,
    };
}

function buildPickedUpPayload(overrides = {}) {
    return {
        event_type: 'picked_up',
        confirmation_state: 'reported',
        from_holder: SENDER_HOLDER,
        to_holder: DRIVER_HOLDER,
        ...overrides,
    };
}

describe('shipments.service.recordShipmentEvent — V3 Phase 2A', () => {
    let session;

    beforeEach(() => {
        jest.clearAllMocks();

        session = {
            withTransaction: jest.fn(async (fn) => fn()),
            endSession: jest.fn(async () => undefined),
        };
        jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);

        shipmentsRepository.findById.mockResolvedValue(buildShipment());
        shipmentEventsRepository.getNextSequenceNo.mockResolvedValue(2);
        shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => ({
            _id: '507f1f77bcf86cd799439040',
            created_at: new Date('2026-05-01T12:00:00.000Z'),
            ...data,
        }));
        // Phase 2B: the service calls findByShipmentId after appending
        // to recompute projection. Default to a single record reflecting
        // the just-appended event so projection is deterministic; tests
        // that need full event history override per-test.
        shipmentEventsRepository.findByShipmentId.mockImplementation(async () => {
            const lastAppended = shipmentEventsRepository.createShipmentEvent.mock.results
                .at(-1)?.value;
            const resolved = lastAppended ? await lastAppended : null;
            return resolved ? [resolved] : [];
        });
        shipmentsRepository.updateShipmentProjection.mockImplementation(
            async (id, projection) => ({ _id: id, ...projection }),
        );
        // Default: no location resolves. Tests that need an owned
        // location override this per-test.
        locationsRepository.findById.mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('happy path', () => {
        it('appends exactly one event row with the recorded fields', async () => {
            const { event } = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                buildPickedUpPayload(),
                buildContext(),
            );

            expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
            const [data] = shipmentEventsRepository.createShipmentEvent.mock.calls[0];
            expect(data).toEqual(expect.objectContaining({
                shipment_id: SHIPMENT_ID,
                sequence_no: 2,
                event_type: 'picked_up',
                from_holder: expect.objectContaining({ holder_type: 'sender', contact_id: CONTACT_ID }),
                to_holder: expect.objectContaining({ holder_type: 'driver', user_id: DRIVER_USER_ID }),
                confirmation_state: 'reported',
                corrects_event_id: null,
                initiated_by_user_id: USER_ID,
                reported_by_account_id: ORIGIN_ACCOUNT_ID,
            }));
            expect(event.event_type).toBe('picked_up');
        });

        it('passes session to both getNextSequenceNo and createShipmentEvent', async () => {
            await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

            expect(shipmentEventsRepository.getNextSequenceNo).toHaveBeenCalledWith(
                SHIPMENT_ID,
                { session },
            );
            expect(shipmentEventsRepository.createShipmentEvent.mock.calls[0][1]).toEqual({ session });
        });

        // Phase 2A boundary regression: even though Phase 2B now wires
        // projection (via the new updateShipmentProjection method), the
        // deprecated updateShipmentCustodyTransfer must NOT be called
        // and active_assignment must NOT be touched. The event command
        // path still doesn't drive driver assignment.
        it('does NOT touch the deprecated custody-transfer helper or active_assignment', async () => {
            await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

            expect(shipmentsRepository.updateShipmentCustodyTransfer).not.toHaveBeenCalled();
            expect(shipmentsRepository.updateShipmentAssignment).not.toHaveBeenCalled();
        });
    });

    // V3 Phase 2B — projection wiring. Each accepted event command must
    // append its event AND recompute/persist the shipment projection
    // inside the same transaction. The persisted fields are limited to
    // the four Phase 2B projection fields by the repository's
    // updateShipmentProjection allowlist.
    describe('phase 2b projection wiring', () => {
        it('returns { event, projection } and persists projection via updateShipmentProjection', async () => {
            const result = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                buildPickedUpPayload(),
                buildContext(),
            );

            expect(result).toEqual(expect.objectContaining({
                event: expect.objectContaining({ event_type: 'picked_up' }),
                projection: expect.objectContaining({
                    current_status: 'in_transit',
                    current_holder: expect.objectContaining({ holder_type: 'driver', user_id: DRIVER_USER_ID }),
                    last_event_at: expect.any(Date),
                }),
            }));
            expect(shipmentsRepository.updateShipmentProjection).toHaveBeenCalledTimes(1);
        });

        it('persists projection inside the same session as the event append', async () => {
            await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

            const [, , options] = shipmentsRepository.updateShipmentProjection.mock.calls[0];
            // The projection write is also the lifecycle_version CAS owner:
            // it carries the expected pre-event generation captured from
            // the in-transaction shipment read (0 for this baseline).
            expect(options).toEqual({ session, expectedLifecycleVersion: 0 });
            // findByShipmentId is called inside the same transaction
            // (with the same session) to read back the full ordered
            // event history for projection recompute.
            expect(shipmentEventsRepository.findByShipmentId).toHaveBeenCalledWith(
                SHIPMENT_ID,
                { session },
            );
        });

        it('passes ONLY the four projection fields to updateShipmentProjection (allowlist)', async () => {
            await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

            const [, projection] = shipmentsRepository.updateShipmentProjection.mock.calls[0];
            expect(Object.keys(projection).sort()).toEqual(
                ['current_account_id', 'current_holder', 'current_status', 'last_event_at'].sort(),
            );
            // Defensive: never leak origin/planned/sender/recipient/etc.
            expect(projection).not.toHaveProperty('origin_account_id');
            expect(projection).not.toHaveProperty('planned_account_id');
            expect(projection).not.toHaveProperty('sender');
            expect(projection).not.toHaveProperty('recipient');
        });

        it('uses event.created_at as last_event_at on the persisted projection', async () => {
            const recordedAt = new Date('2026-05-01T13:30:00.000Z');
            shipmentEventsRepository.createShipmentEvent.mockImplementationOnce(async (data) => ({
                _id: '507f1f77bcf86cd799439040',
                created_at: recordedAt,
                ...data,
            }));

            const { projection } = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                buildPickedUpPayload(),
                buildContext(),
            );

            expect(projection.last_event_at).toEqual(recordedAt);
        });

        it('does NOT change current_account_id when to_holder is a driver (no account authority transfer)', async () => {
            // Projection derives from the in-transaction re-read, so the
            // baseline must be returned for both the pre-transaction
            // standing read and the in-transaction read.
            shipmentsRepository.findById.mockResolvedValue(buildShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
            }));

            const { projection } = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                buildPickedUpPayload(), // to_holder = DRIVER_HOLDER
                buildContext(),
            );

            expect(projection.current_account_id).toBe(ORIGIN_ACCOUNT_ID);
        });

        it('DOES change current_account_id when to_holder is an explicit account holder', async () => {
            const HANDOFF_ACCOUNT_ID = '507f1f77bcf86cd799439007';
            shipmentsRepository.findById.mockResolvedValue(buildShipment({
                current_account_id: ORIGIN_ACCOUNT_ID,
            }));

            const { projection } = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                {
                    event_type: 'transferred',
                    from_holder: ACCOUNT_HOLDER,
                    to_holder: { holder_type: 'account', account_id: HANDOFF_ACCOUNT_ID },
                },
                buildContext(),
            );

            expect(projection.current_account_id).toBe(HANDOFF_ACCOUNT_ID);
        });

        it.each([
            ['picked_up', { from_holder: SENDER_HOLDER, to_holder: DRIVER_HOLDER }, 'in_transit'],
            ['transferred', { from_holder: DRIVER_HOLDER, to_holder: LOCATION_HOLDER }, 'in_transit'],
            ['out_for_delivery', { from_holder: LOCATION_HOLDER, to_holder: DRIVER_HOLDER }, 'out_for_delivery'],
            ['delivered', { from_holder: DRIVER_HOLDER, to_holder: RECIPIENT_HOLDER }, 'delivered'],
        ])('event_type=%s drives projection.current_status to %s', async (event_type, holders, expectedStatus) => {
            const { projection } = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                { event_type, ...holders },
                buildContext(),
            );

            expect(projection.current_status).toBe(expectedStatus);
            expect(projection.current_holder).toEqual(expect.objectContaining({
                holder_type: holders.to_holder.holder_type,
            }));
        });

        it('does NOT persist projection when validation fails (invalid event_type)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ event_type: 'mystery' }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_event_type_invalid');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
            expect(shipmentsRepository.updateShipmentProjection).not.toHaveBeenCalled();
        });

        it('does NOT persist projection when account has no standing', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload(),
                    buildContext(UNRELATED_ACCOUNT_ID),
                ),
            ).rejects.toThrow('shipment_event_no_standing');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
            expect(shipmentsRepository.updateShipmentProjection).not.toHaveBeenCalled();
        });

        it('does NOT persist projection when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValueOnce(null);

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext()),
            ).rejects.toThrow('shipment_not_found');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
            expect(shipmentsRepository.updateShipmentProjection).not.toHaveBeenCalled();
        });

        it('does NOT persist projection when sequence allocation exhausts retries (sequence_conflict)', async () => {
            shipmentEventsRepository.createShipmentEvent.mockImplementation(async () => {
                const error = Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { shipment_id: 1, sequence_no: 1 },
                });
                throw error;
            });

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext()),
            ).rejects.toThrow('shipment_event_sequence_conflict');

            // Each retry attempt's transaction is aborted before reaching
            // the projection write — updateShipmentProjection must never
            // be called when the event append cannot succeed.
            expect(shipmentsRepository.updateShipmentProjection).not.toHaveBeenCalled();
        });
    });

    describe('account standing', () => {
        it('accepts active account matching origin_account_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(ORIGIN_ACCOUNT_ID)),
            ).resolves.toBeTruthy();
        });

        it('accepts active account matching current_account_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(CURRENT_ACCOUNT_ID)),
            ).resolves.toBeTruthy();
        });

        it('accepts active account matching a pending route_chain hop', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(HOP_PENDING_ID)),
            ).resolves.toBeTruthy();
        });

        it('accepts active account matching an active route_chain hop', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(HOP_ACTIVE_ID)),
            ).resolves.toBeTruthy();
        });

        it('accepts active account matching a completed route_chain hop (route standing retained for event recording)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(HOP_COMPLETED_ID)),
            ).resolves.toBeTruthy();
        });

        it('rejects active account whose ONLY connection is a cancelled route_chain hop', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(HOP_CANCELLED_ID)),
            ).rejects.toThrow('shipment_event_no_standing');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects active account that matches partner_id only (partner_id never grants standing)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(PARTNER_ID)),
            ).rejects.toThrow('shipment_event_no_standing');
        });

        it('rejects active account that matches no standing source', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(UNRELATED_ACCOUNT_ID)),
            ).rejects.toThrow('shipment_event_no_standing');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });

        it('does not derive standing from sender/recipient holder snapshot on the shipment', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipment({
                origin_account_id: ORIGIN_ACCOUNT_ID,
                current_account_id: null,
                route_chain: { hops: [] },
                partner_id: null,
                sender: { name: 'S', phone: '+963900000000', contact_id: CONTACT_ID },
                recipient: { name: 'R', phone: '+963900000001', contact_id: CONTACT_ID },
            }));

            // The unrelated account is the sender's contact — must still be rejected.
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(UNRELATED_ACCOUNT_ID)),
            ).rejects.toThrow('shipment_event_no_standing');
        });

        // Origin account always has standing even on a shipment with no
        // current_account_id and no route_chain hops. Locks in that
        // hasAccountStanding correctly handles the empty-routing case
        // and does not break origin standing.
        it('grants origin account standing when route_chain is empty and current_account_id is null', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipment({
                origin_account_id: ORIGIN_ACCOUNT_ID,
                current_account_id: null,
                route_chain: { hops: [] },
                partner_id: null,
            }));

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(ORIGIN_ACCOUNT_ID)),
            ).resolves.toBeTruthy();

            expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
        });

        it('rejects unrelated account when route_chain is empty and current_account_id is null (no wildcard)', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipment({
                origin_account_id: ORIGIN_ACCOUNT_ID,
                current_account_id: null,
                route_chain: { hops: [] },
                partner_id: null,
            }));

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(UNRELATED_ACCOUNT_ID)),
            ).rejects.toThrow('shipment_event_no_standing');
        });
    });

    describe('shipment lookup', () => {
        it('rejects when shipment is not found', async () => {
            shipmentsRepository.findById.mockResolvedValue(null);

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext()),
            ).rejects.toThrow('shipment_not_found');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });
    });

    describe('event type / confirmation state validation', () => {
        for (const event_type of ['picked_up', 'transferred', 'out_for_delivery', 'delivered']) {
            it(`accepts supported event_type: ${event_type}`, async () => {
                const { event } = await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({
                        event_type,
                        from_holder: ACCOUNT_HOLDER,
                        to_holder: event_type === 'delivered' ? RECIPIENT_HOLDER : DRIVER_HOLDER,
                    }),
                    buildContext(),
                );
                expect(event.event_type).toBe(event_type);
            });
        }

        for (const event_type of ['created', 'create_shipment', 'receive_at_location', 'handover_to_account', 'dispatch_to_driver', 'deliver_to_recipient', 'delivery_attempted', 'delivery_failed', 'return_started', 'returned', 'corrected', 'disputed', 'cancelled', 'mystery']) {
            it(`rejects unsupported / deferred event_type: ${event_type}`, async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload({ event_type }), buildContext()),
                ).rejects.toThrow('shipment_event_event_type_invalid');
            });
        }

        for (const confirmation_state of ['reported', 'confirmed']) {
            it(`accepts supported confirmation_state: ${confirmation_state}`, async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload({ confirmation_state }), buildContext()),
                ).resolves.toBeTruthy();
            });
        }

        for (const confirmation_state of ['rejected', 'corrected', 'disputed', 'unconfirmed', 'mystery']) {
            it(`rejects deferred / invalid confirmation_state: ${confirmation_state}`, async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload({ confirmation_state }), buildContext()),
                ).rejects.toThrow('shipment_event_confirmation_state_invalid');
            });
        }

        it('rejects non-null corrects_event_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ corrects_event_id: '507f1f77bcf86cd799439055' }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_corrects_event_id_forbidden');
        });
    });

    describe('holder validation', () => {
        it('rejects missing from_holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ from_holder: undefined }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_from_holder_required');
        });

        it('rejects missing to_holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ to_holder: undefined }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_required');
        });

        it('rejects generic contact holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ from_holder: { holder_type: 'contact', contact_id: CONTACT_ID } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_from_holder_holder_type_invalid');
        });

        it('rejects sender holder carrying account_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ from_holder: { holder_type: 'sender', account_id: ORIGIN_ACCOUNT_ID } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_from_holder_person_holder_authority_forbidden');
        });

        it('rejects recipient holder carrying location_id or partner_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ to_holder: { holder_type: 'recipient', location_id: LOCATION_ID } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_person_holder_authority_forbidden');

            jest.clearAllMocks();
            shipmentsRepository.findById.mockResolvedValue(buildShipment());
            shipmentEventsRepository.getNextSequenceNo.mockResolvedValue(2);
            shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => ({ _id: 'evt', ...data }));

            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ to_holder: { holder_type: 'recipient', partner_id: PARTNER_ID } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_person_holder_authority_forbidden');
        });

        it('requires account_id on account holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ from_holder: { holder_type: 'account' } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_from_holder_account_id_required');
        });

        it('requires user_id on driver holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ to_holder: { holder_type: 'driver' } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_user_id_required');
        });

        it('requires location_id on location holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ to_holder: { holder_type: 'location' } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_location_id_required');
        });

        it('requires partner_id on partner holder', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({ to_holder: { holder_type: 'partner' } }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_partner_id_required');
        });

        it('accepts a valid partner-to-location transferred command', async () => {
            const { event } = await shipmentsService.recordShipmentEvent(
                SHIPMENT_ID,
                {
                    event_type: 'transferred',
                    confirmation_state: 'confirmed',
                    from_holder: PARTNER_HOLDER,
                    to_holder: LOCATION_HOLDER,
                },
                buildContext(),
            );
            expect(event.event_type).toBe('transferred');
        });
    });

    describe('sequence allocation', () => {
        it('retries on duplicate (shipment_id, sequence_no) collision and eventually succeeds', async () => {
            let callCount = 0;
            shipmentEventsRepository.getNextSequenceNo.mockImplementation(async () => 2 + callCount);
            shipmentEventsRepository.createShipmentEvent.mockImplementation(async (data) => {
                callCount += 1;
                if (callCount < 3) {
                    const error = Object.assign(new Error('dup'), {
                        code: 11000,
                        keyPattern: { shipment_id: 1, sequence_no: 1 },
                    });
                    throw error;
                }
                return { _id: 'evt-final', ...data };
            });

            const { event } = await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

            expect(event._id).toBe('evt-final');
            expect(callCount).toBe(3);
        });

        it('throws stable shipment_event_sequence_conflict after the bounded retries are exhausted', async () => {
            shipmentEventsRepository.createShipmentEvent.mockImplementation(async () => {
                const error = Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { shipment_id: 1, sequence_no: 1 },
                });
                throw error;
            });

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext()),
            ).rejects.toThrow('shipment_event_sequence_conflict');
        });

        it('does not retry on non-sequence duplicate-key errors', async () => {
            shipmentEventsRepository.createShipmentEvent.mockImplementation(async () => {
                const error = Object.assign(new Error('dup'), {
                    code: 11000,
                    keyPattern: { tracking_id: 1 },
                });
                throw error;
            });

            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext()),
            ).rejects.toThrow();
            expect(shipmentEventsRepository.createShipmentEvent).toHaveBeenCalledTimes(1);
        });
    });

    describe('payload guard', () => {
        it('rejects missing account context (no _id)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), {
                    account: null,
                    initiated_by_user_id: USER_ID,
                }),
            ).rejects.toThrow('shipment_event_no_standing');
        });

        it('rejects missing initiated_by_user_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), {
                    account: { _id: ORIGIN_ACCOUNT_ID },
                    initiated_by_user_id: null,
                }),
            ).rejects.toThrow('shipment_event_payload_invalid');
        });

        // Defense-in-depth: the route validator already rejects unknown
        // top-level / holder fields, but the service layer must too because
        // it can be called directly from internal flows / tests. A direct
        // caller cannot smuggle e.g. `status_before`, `occurred_at`,
        // `action`, or random holder keys past the service.
        it('rejects unknown top-level command field (e.g. status_before)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    { ...buildPickedUpPayload(), status_before: 'awaiting_pickup' },
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_field_not_allowed');
            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects unknown from_holder field (e.g. action)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({
                        from_holder: {
                            holder_type: 'sender',
                            contact_id: CONTACT_ID,
                            action: 'handoff',
                        },
                    }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_from_holder_unknown_field');
            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });

        it('rejects unknown to_holder field (e.g. status)', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    buildPickedUpPayload({
                        to_holder: {
                            holder_type: 'driver',
                            user_id: DRIVER_USER_ID,
                            status: 'received',
                        },
                    }),
                    buildContext(),
                ),
            ).rejects.toThrow('shipment_event_to_holder_unknown_field');
            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });
    });

    // ----------------------------------------------------------------
    // V3 Phase 2A1 — confirmation_state derivation (RECEIVING-SIDE rule)
    // ----------------------------------------------------------------
    //
    // confirmed = the receiving side / party taking custody records or
    //             accepts the event.
    // reported  = the sending side or another actor records the event on
    //             behalf of reality.
    //
    // Receiving-side proof is per-to_holder type:
    //   - account   → confirmed iff to_holder.account_id === active account
    //   - location  → confirmed iff server-resolved location.account_id ===
    //                 active account (client-supplied account_id ignored)
    //   - partner   → reported (no authoritative partner-account proof)
    //   - driver    → confirmed iff active user.user_id === to_holder.user_id
    //   - sender    → reported (no sender auth)
    //   - recipient → reported (no OTP/signature/proof)
    //
    // Per-event:
    //   - picked_up / transferred / out_for_delivery → check to_holder
    //   - delivered → ALWAYS reported (no recipient-side auth in Phase 2A)
    describe('confirmation_state derivation (Phase 2A1 receiving-side rule)', () => {
        function ctx({ accountId = ORIGIN_ACCOUNT_ID, userId = USER_ID } = {}) {
            return {
                account: { _id: accountId, account_type: 'logistics', is_active: true },
                user: { user_id: userId },
                initiated_by_user_id: userId,
            };
        }

        function recordedConfirmationState() {
            return shipmentEventsRepository.createShipmentEvent.mock.calls[0][0].confirmation_state;
        }

        describe('client trust boundary', () => {
            it('client cannot force confirmed when active account is not the receiving side', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        confirmation_state: 'confirmed',
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('client sends reported but backend can prove receiving side → records confirmed', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        confirmation_state: 'reported',
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'account', account_id: ORIGIN_ACCOUNT_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('confirmed');
            });

            it('missing client confirmation_state still records a deterministic backend value', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    },
                    ctx(),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('null client confirmation_state still records a deterministic backend value', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        confirmation_state: null,
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    },
                    ctx(),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('account holder receiving side', () => {
            it('to_holder.account === active account → confirmed', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'account', account_id: CURRENT_ACCOUNT_ID },
                    },
                    ctx({ accountId: CURRENT_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('confirmed');
            });

            it('to_holder.account !== active account → reported', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'account', account_id: HOP_PENDING_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('location holder receiving side (server-side resolution)', () => {
            it('server-resolved location.account === active account → confirmed', async () => {
                locationsRepository.findById.mockResolvedValue({
                    _id: LOCATION_ID,
                    account_id: CURRENT_ACCOUNT_ID,
                });

                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'location', location_id: LOCATION_ID },
                    },
                    ctx({ accountId: CURRENT_ACCOUNT_ID }),
                );
                expect(locationsRepository.findById).toHaveBeenCalledWith(LOCATION_ID);
                expect(recordedConfirmationState()).toBe('confirmed');
            });

            it('server-resolved location.account !== active account → reported', async () => {
                locationsRepository.findById.mockResolvedValue({
                    _id: LOCATION_ID,
                    account_id: UNRELATED_ACCOUNT_ID,
                });

                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'location', location_id: LOCATION_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('location server lookup returns null (not found) → reported', async () => {
                locationsRepository.findById.mockResolvedValue(null);

                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'location', location_id: LOCATION_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('location server lookup throws → reported (never trusts client)', async () => {
                locationsRepository.findById.mockRejectedValue(new Error('db blip'));

                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'location', location_id: LOCATION_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('partner holder receiving side', () => {
            it('partner is always reported in Phase 2A (no authoritative partner-account proof)', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'partner', partner_id: PARTNER_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('driver holder receiving side', () => {
            it('active user IS the to_holder driver → confirmed', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'out_for_delivery',
                        from_holder: { holder_type: 'location', location_id: LOCATION_ID },
                        to_holder: { holder_type: 'driver', user_id: USER_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('confirmed');
            });

            it('admin/operator records to_holder driver for someone else → reported', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'out_for_delivery',
                        from_holder: { holder_type: 'location', location_id: LOCATION_ID },
                        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('person holders never anchor confirmed', () => {
            it('to_holder = sender → reported (no sender auth in Phase 2A)', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'sender', contact_id: CONTACT_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('to_holder = recipient → reported (no recipient auth in Phase 2A)', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                        to_holder: { holder_type: 'recipient', contact_id: CONTACT_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('client smuggling defense', () => {
            it('client sends to_holder.location with smuggled account_id → validation rejects', async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(
                        SHIPMENT_ID,
                        {
                            event_type: 'transferred',
                            from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                            to_holder: {
                                holder_type: 'location',
                                location_id: LOCATION_ID,
                                account_id: ORIGIN_ACCOUNT_ID,
                            },
                        },
                        ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                    ),
                ).rejects.toThrow('shipment_event_to_holder_holder_ref_not_allowed');
                expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
            });

            it('client sends to_holder.partner with smuggled account_id → validation rejects', async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(
                        SHIPMENT_ID,
                        {
                            event_type: 'transferred',
                            from_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                            to_holder: {
                                holder_type: 'partner',
                                partner_id: PARTNER_ID,
                                account_id: ORIGIN_ACCOUNT_ID,
                            },
                        },
                        ctx({ accountId: ORIGIN_ACCOUNT_ID }),
                    ),
                ).rejects.toThrow('shipment_event_to_holder_holder_ref_not_allowed');
            });
        });

        describe('directional event behavior', () => {
            it('picked_up: sending side (active = origin) reports → reported', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'picked_up',
                        from_holder: SENDER_HOLDER,
                        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID, userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('transferred: from_holder match alone is NOT enough (only to_holder counts)', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'transferred',
                        from_holder: { holder_type: 'driver', user_id: USER_ID },
                        to_holder: { holder_type: 'location', location_id: LOCATION_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('out_for_delivery: dispatch/admin → reported', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'out_for_delivery',
                        from_holder: { holder_type: 'location', location_id: LOCATION_ID },
                        to_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('delivered: ALWAYS reported in Phase 2A (no recipient-side auth)', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'delivered',
                        from_holder: { holder_type: 'driver', user_id: USER_ID },
                        to_holder: { holder_type: 'recipient', contact_id: CONTACT_ID },
                    },
                    ctx({ userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });

            it('delivered: ALWAYS reported even if to_holder.account matches active account', async () => {
                await shipmentsService.recordShipmentEvent(
                    SHIPMENT_ID,
                    {
                        event_type: 'delivered',
                        from_holder: { holder_type: 'driver', user_id: USER_ID },
                        to_holder: { holder_type: 'account', account_id: ORIGIN_ACCOUNT_ID },
                    },
                    ctx({ accountId: ORIGIN_ACCOUNT_ID, userId: USER_ID }),
                );
                expect(recordedConfirmationState()).toBe('reported');
            });
        });

        describe('client cannot smuggle deferred confirmation_state values', () => {
            it('rejected → 400, never recorded', async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(
                        SHIPMENT_ID,
                        buildPickedUpPayload({ confirmation_state: 'rejected' }),
                        ctx(),
                    ),
                ).rejects.toThrow('shipment_event_confirmation_state_invalid');
                expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
            });

            it('disputed → 400, never recorded', async () => {
                await expect(
                    shipmentsService.recordShipmentEvent(
                        SHIPMENT_ID,
                        buildPickedUpPayload({ confirmation_state: 'disputed' }),
                        ctx(),
                    ),
                ).rejects.toThrow('shipment_event_confirmation_state_invalid');
            });
        });

        describe('deriveConfirmationState helper (async pure function)', () => {
            it('exposes deriveConfirmationState + actorMatchesHolder + activeActorIsReceivingSide', () => {
                expect(typeof shipmentsService.deriveConfirmationState).toBe('function');
                expect(typeof shipmentsService.actorMatchesHolder).toBe('function');
                expect(typeof shipmentsService.activeActorIsReceivingSide).toBe('function');
            });

            it('returns confirmed for picked_up when to_holder.account matches active account', async () => {
                const result = await shipmentsService.deriveConfirmationState({
                    event_type: 'picked_up',
                    to_holder: { holder_type: 'account', account_id: ORIGIN_ACCOUNT_ID },
                    user: { user_id: USER_ID },
                    account: { _id: ORIGIN_ACCOUNT_ID },
                });
                expect(result).toBe('confirmed');
            });

            it('returns confirmed for transferred when active user IS the to_holder driver', async () => {
                const result = await shipmentsService.deriveConfirmationState({
                    event_type: 'transferred',
                    to_holder: { holder_type: 'driver', user_id: USER_ID },
                    user: { user_id: USER_ID },
                    account: { _id: ORIGIN_ACCOUNT_ID },
                });
                expect(result).toBe('confirmed');
            });

            it('returns reported for delivered always (no recipient auth)', async () => {
                const result = await shipmentsService.deriveConfirmationState({
                    event_type: 'delivered',
                    to_holder: { holder_type: 'recipient' },
                    user: { user_id: USER_ID },
                    account: { _id: ORIGIN_ACCOUNT_ID },
                });
                expect(result).toBe('reported');
            });

            it('returns reported by default for unsupported event_type (defensive)', async () => {
                const result = await shipmentsService.deriveConfirmationState({
                    event_type: 'mystery',
                    to_holder: { holder_type: 'driver', user_id: USER_ID },
                    user: { user_id: USER_ID },
                    account: { _id: ORIGIN_ACCOUNT_ID },
                });
                expect(result).toBe('reported');
            });

            it('uses injected locationsRepository dep (never trusts client account_id on location)', async () => {
                const fakeLocationsRepo = {
                    findById: jest.fn().mockResolvedValue({ _id: LOCATION_ID, account_id: ORIGIN_ACCOUNT_ID }),
                };
                const result = await shipmentsService.deriveConfirmationState(
                    {
                        event_type: 'transferred',
                        to_holder: { holder_type: 'location', location_id: LOCATION_ID },
                        user: { user_id: USER_ID },
                        account: { _id: ORIGIN_ACCOUNT_ID },
                    },
                    { locationsRepository: fakeLocationsRepo },
                );
                expect(fakeLocationsRepo.findById).toHaveBeenCalledWith(LOCATION_ID);
                expect(result).toBe('confirmed');
            });
        });
    });

});
