// V3 Phase 2A — service-level tests for recordShipmentEvent.
//
// These tests cover the command boundary only:
//   - account standing via origin / current / planned account ids
//   - happy-path event types and confirmation states
//   - holder shape rules (incl. sender/recipient authority rejection)
//   - exactly one event row appended per accepted command
//   - sequence allocation + duplicate-key retry
//   - no shipment projection mutation

const mongoose = require('mongoose');

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentAssignment: jest.fn(),
    updateShipmentCustodyTransfer: jest.fn(),
    listShipments: jest.fn(),
    createShipment: jest.fn(),
    existsByTrackingId: jest.fn(),
    findByTrackingId: jest.fn(),
}));

jest.mock('../src/modules/shipments/shipment_events.repository', () => ({
    createShipmentEvent: jest.fn(),
    getNextSequenceNo: jest.fn(),
    findByShipmentId: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const shipmentEventsRepository = require('../src/modules/shipments/shipment_events.repository');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ORIGIN_ACCOUNT_ID = '507f1f77bcf86cd799439001';
const CURRENT_ACCOUNT_ID = '507f1f77bcf86cd799439002';
const PLANNED_ACCOUNT_ID = '507f1f77bcf86cd799439003';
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
        planned_account_id: PLANNED_ACCOUNT_ID,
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
            ...data,
        }));
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('happy path', () => {
        it('appends exactly one event row with the recorded fields', async () => {
            const event = await shipmentsService.recordShipmentEvent(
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

        it('does NOT mutate shipment projection (no custody-transfer / assignment update calls)', async () => {
            await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

            expect(shipmentsRepository.updateShipmentCustodyTransfer).not.toHaveBeenCalled();
            expect(shipmentsRepository.updateShipmentAssignment).not.toHaveBeenCalled();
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

        it('accepts active account matching planned_account_id', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(PLANNED_ACCOUNT_ID)),
            ).resolves.toBeTruthy();
        });

        it('rejects active account that matches none of origin/current/planned', async () => {
            await expect(
                shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext(UNRELATED_ACCOUNT_ID)),
            ).rejects.toThrow('shipment_event_no_standing');

            expect(shipmentEventsRepository.createShipmentEvent).not.toHaveBeenCalled();
        });

        it('does not derive standing from sender/recipient holder snapshot on the shipment', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildShipment({
                origin_account_id: ORIGIN_ACCOUNT_ID,
                current_account_id: null,
                planned_account_id: null,
                sender: { name: 'S', phone: '+963900000000', contact_id: CONTACT_ID },
                recipient: { name: 'R', phone: '+963900000001', contact_id: CONTACT_ID },
            }));

            // The unrelated account is the sender's contact — must still be rejected.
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
                const event = await shipmentsService.recordShipmentEvent(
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
            const event = await shipmentsService.recordShipmentEvent(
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

            const event = await shipmentsService.recordShipmentEvent(SHIPMENT_ID, buildPickedUpPayload(), buildContext());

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
    });
});
