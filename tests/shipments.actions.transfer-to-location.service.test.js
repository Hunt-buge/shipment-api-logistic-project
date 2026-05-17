// Slice 3 own-location custody — transfer_to_location service-level
// eligibility, resolver labels, and orchestrator tests.
//
// See docs/architecture/own-network-terminal-actions-plan.md and the
// Slice 3 prompt at docs/architecture/slice-3-own-location-custody-prompt.md.
// This is a normal in-network action — it is NOT an alias / wrapper /
// reuse of report_delivered / report_handover / transfer_to_account /
// transfer_to_partner / dispatch_to_driver / confirm_delivery /
// confirm_collection, and the operator-only POST /shipments/:id/events
// surface is not widened.

jest.mock('../src/modules/shipments/shipments.repository', () => ({
    findById: jest.fn(),
    updateShipmentRouteChain: jest.fn(),
}));
jest.mock('../src/modules/shipment_packages/shipment_packages.repository', () => ({
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/shipments/events/shipments.events.repository', () => ({
    getNextSequenceNo: jest.fn(),
    createShipmentEvent: jest.fn(),
    findByShipmentId: jest.fn(),
}));
jest.mock('../src/modules/user_roles/user_roles.repository', () => ({
    findUserRole: jest.fn(),
    findUserRolesByUserId: jest.fn(),
}));
jest.mock('../src/modules/locations/locations.repository', () => ({
    findById: jest.fn(),
}));

const shipmentsService = require('../src/modules/shipments/shipments.service');
const shipmentsRepository = require('../src/modules/shipments/shipments.repository');
const locationsRepository = require('../src/modules/locations/locations.repository');

const { mapReadableMessage } = require('../src/utils/responseMessages');
const messageKeys = require('../src/config/messageKeys.shared.json');

const SHIPMENT_ID = '507f1f77bcf86cd799439030';
const ACCOUNT_A = '507f1f77bcf86cd799439500';
const ACCOUNT_B = '507f1f77bcf86cd799439501';
const ACCOUNT_OTHER = '507f1f77bcf86cd799439999';
const LOCATION_ID = '507f1f77bcf86cd799439040';
const OTHER_LOCATION_ID = '507f1f77bcf86cd799439041';
const PARTNER_ID = '507f1f77bcf86cd799439701';
const ADMIN_USER_ID = '507f1f77bcf86cd799439011';
const DRIVER_USER_ID = '507f1f77bcf86cd799439055';
const OTHER_DRIVER_USER_ID = '507f1f77bcf86cd799439056';

function adminContext(accountId, defaultLocationId = null) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'admin', default_location_id: defaultLocationId },
    };
}

function operationsContext(accountId, defaultLocationId = null) {
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: ADMIN_USER_ID },
        userRoles: [],
        activeMembership: { role: 'operations', default_location_id: defaultLocationId },
    };
}

function driverContext(accountId, userId = DRIVER_USER_ID, controllingAccountId = null) {
    const targetAccountId = controllingAccountId || accountId;
    return {
        account: { _id: accountId, account_type: 'logistics' },
        user: { user_id: userId },
        userRoles: [
            {
                user_id: userId,
                account_id: targetAccountId,
                role: 'driver',
                is_active: true,
                is_deleted: false,
            },
        ],
        activeMembership: { role: 'driver' },
    };
}

// Own-network in_transit shipment with the parcel currently held by a
// driver (the typical post-pickup state). The shipment carries a typed
// `location` hop as the route's next pending step — that hop is the
// plan the action executes. `collection_location_id` is set to the same
// location id so the recipient-collection branch of projection also
// fires on transfer (the `delivery_type === 'collection_location'` shape).
function buildOwnNetworkInTransitShipment(overrides = {}) {
    return {
        _id: SHIPMENT_ID,
        current_status: 'in_transit',
        delivery_type: 'collection_location',
        collection_location_id: LOCATION_ID,
        origin_account_id: ACCOUNT_A,
        current_account_id: ACCOUNT_A,
        current_holder: { holder_type: 'driver', user_id: DRIVER_USER_ID, acquired_at: new Date('2026-05-06T01:00:00Z') },
        route_chain: {
            hops: [
                { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: LOCATION_ID, status: 'pending' },
            ],
        },
        partner_id: null,
        ...overrides,
    };
}

function buildOwnedActiveLocation(overrides = {}) {
    return { _id: LOCATION_ID, account_id: ACCOUNT_A, is_active: true, ...overrides };
}

beforeEach(() => {
    jest.clearAllMocks();
});

// =====================================================================
// Resolver — labels and eligibility shapes
// =====================================================================
describe('resolveShipmentNextAction — transfer_to_location cascade', () => {
    it('A admin sees Transfer to Location with requires:[] (server derives target from shipment plan)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toEqual({
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.transferToLocation),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-location`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('A operations sees Transfer to Location under the same eligibility', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment(),
            ...operationsContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_location');
        expect(action?.requires).toEqual([]);
    });

    it('current driver sees Drop at Location with requires:[] (label distinct from admin/ops)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment(),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action).toEqual({
            key: 'transfer_to_location',
            label: mapReadableMessage(messageKeys.shipmentAction.dropAtLocation),
            endpoint: `/shipments/${SHIPMENT_ID}/actions/transfer-to-location`,
            method: 'POST',
            requires: [],
            enabled: true,
            disabled_reason: null,
        });
    });

    it('does NOT surface transfer_to_location when the route has no pending location hop', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                delivery_type: 'to_address',
                collection_location_id: null,
                route_chain: { hops: [] },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('does NOT surface transfer_to_location when current_holder is already a location (post-transfer repeat-loop guard)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                current_holder: { holder_type: 'location', location_id: LOCATION_ID, acquired_at: new Date() },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('same-account driver who is NOT the current holder does NOT receive transfer_to_location (cascade may still emit a different action like dispatch_to_driver)', () => {
        // The transfer_to_location driver path requires
        // current_holder.user_id === auth user. A same-account driver
        // who is not the current holder must not see Drop at Location;
        // the cascade may still emit another action (dispatch_to_driver
        // currently allows any active driver to self-dispatch from
        // in_transit), but transfer_to_location specifically must not
        // surface.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID, acquired_at: new Date() },
            }),
            ...driverContext(ACCOUNT_A, DRIVER_USER_ID),
        });
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('does NOT shadow transfer_to_account when a pending downstream account hop exists', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null }],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_account');
    });

    it('does NOT shadow transfer_to_partner when the next route hop is a typed partner hop', () => {
        // A typed partner hop is the next pending route step; the
        // transfer_to_partner cascade owns this state, so
        // transfer_to_location must yield.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                partner_id: null,
                collection_location_id: null,
                delivery_type: 'to_address',
                route_chain: {
                    hops: [
                        { index: 0, type: 'partner', partner_id: PARTNER_ID, status: 'pending' },
                    ],
                },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_partner');
    });

    it('does NOT surface transfer_to_location for status=created (in_transit only)', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                current_status: 'created',
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).not.toBe('transfer_to_location');
    });

    it('does NOT surface transfer_to_location once the shipment is delivered', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                current_status: 'delivered',
                current_holder: { holder_type: 'recipient', acquired_at: new Date() },
            }),
            ...adminContext(ACCOUNT_A),
        });
        expect(action).toBeNull();
    });

    it('unrelated account has no standing → cascade returns null', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment(),
            ...adminContext(ACCOUNT_OTHER),
        });
        expect(action).toBeNull();
    });

    it('ranks ABOVE dispatch_to_driver for in_transit own-network shape (per Slice 3 cascade order)', () => {
        // Same shape that would historically surface dispatch_to_driver.
        // Slice 3 places transfer_to_location before dispatch_to_driver
        // — own-location custody should be available before last-mile
        // dispatch.
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment(),
            ...adminContext(ACCOUNT_A),
        });
        expect(action?.key).toBe('transfer_to_location');
        expect(action?.key).not.toBe('dispatch_to_driver');
    });

    it('does NOT shadow receive_from_account for an active hop with received_at=null', () => {
        const action = shipmentsService.resolveShipmentNextAction({
            shipment: buildOwnNetworkInTransitShipment({
                current_account_id: ACCOUNT_B,
                current_holder: { holder_type: 'account', account_id: ACCOUNT_B },
                route_chain: {
                    hops: [{ index: 0, type: 'account', account_id: ACCOUNT_B, status: 'active', received_at: null }],
                },
            }),
            ...adminContext(ACCOUNT_B),
        });
        expect(action?.key).toBe('receive_from_account');
    });
});

// =====================================================================
// Orchestrator — performTransferToLocationAction
// =====================================================================
describe('performTransferToLocationAction', () => {
    function setup(shipmentOverrides = {}, locationDoc = null, recordImpl) {
        const shipment = buildOwnNetworkInTransitShipment(shipmentOverrides);
        shipmentsRepository.findById.mockResolvedValue(shipment);
        locationsRepository.findById.mockResolvedValue(locationDoc || buildOwnedActiveLocation());
        const recordSpy = jest
            .spyOn(shipmentsService, 'recordShipmentEvent')
            .mockImplementation(recordImpl || (async (_id, payload, opts = {}) => {
                // The action commits the typed location-hop advancement
                // inside the recordShipmentEvent transaction via the
                // afterProjectionWrite hook. Invoke the hook here so
                // tests can assert the route_chain write side-effect on
                // the repo mock.
                if (typeof opts.afterProjectionWrite === 'function') {
                    await opts.afterProjectionWrite({ session: 'mock-session', shipment });
                }
                // Capture the override on the shape used by tests; it
                // determines the recorded confirmation_state.
                const recordedConfirmation = opts.confirmationStateOverride || 'reported';
                // Mirror the projection rule for collection-location
                // transfer-to-location: when the to_holder is the
                // shipment's predetermined collection_location, status moves
                // to ready_for_collection. Otherwise keep in_transit.
                const isPickupLocationCloseOut =
                    shipment.delivery_type === 'collection_location'
                    && payload?.to_holder?.holder_type === 'location'
                    && payload?.to_holder?.location_id
                    && shipment.collection_location_id
                    && String(payload.to_holder.location_id) === String(shipment.collection_location_id);
                return {
                    event: { _id: 'evt_tl', event_type: 'transferred', confirmation_state: recordedConfirmation },
                    projection: {
                        current_status: isPickupLocationCloseOut ? 'ready_for_collection' : 'in_transit',
                        current_holder: payload.to_holder,
                        current_account_id: shipment.current_account_id,
                        last_event_at: new Date(),
                    },
                };
            }));
        return { shipment, recordSpy };
    }

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('admin records a transferred event with to_holder=location and from_holder built from current driver holder', async () => {
        const { recordSpy } = setup();

        await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );

        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'location', location_id: LOCATION_ID });
        expect(payload.from_holder).toEqual(expect.objectContaining({
            holder_type: 'driver',
            user_id: DRIVER_USER_ID,
        }));
    });

    it('current driver records the same transferred event shape (with driver from_holder)', async () => {
        const { recordSpy } = setup();
        await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            driverContext(ACCOUNT_A, DRIVER_USER_ID)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, payload] = recordSpy.mock.calls[0];
        expect(payload.event_type).toBe('transferred');
        expect(payload.to_holder).toEqual({ holder_type: 'location', location_id: LOCATION_ID });
    });

    // Confirmation rule (action-local):
    //   - driver actor                                            → reported
    //   - admin/ops with default_location_id === to_holder        → confirmed
    //   - admin/ops with no/different default                      → reported
    describe('confirmation rule (action-local — does not change global derivation)', () => {
        it('driver records reported confirmation_state', async () => {
            const { recordSpy } = setup();
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            );
            expect(result.event.confirmation_state).toBe('reported');
            expect(recordSpy).toHaveBeenCalledTimes(1);
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('reported');
        });

        it('admin with activeMembership.default_location_id === location_id records confirmed', async () => {
            const { recordSpy } = setup();
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A, LOCATION_ID)
            );
            expect(result.event.confirmation_state).toBe('confirmed');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('confirmed');
        });

        it('operations with activeMembership.default_location_id === location_id records confirmed', async () => {
            const { recordSpy } = setup();
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                operationsContext(ACCOUNT_A, LOCATION_ID)
            );
            expect(result.event.confirmation_state).toBe('confirmed');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('confirmed');
        });

        it('admin with no default_location_id records reported', async () => {
            const { recordSpy } = setup();
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A, null)
            );
            expect(result.event.confirmation_state).toBe('reported');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('reported');
        });

        it('admin with default_location_id pointing at a DIFFERENT location than the shipment plan records reported', async () => {
            // Shipment plan's typed location hop = OTHER_LOCATION_ID,
            // member default = LOCATION_ID → derived target
            // (OTHER_LOCATION_ID) does not match member default, so
            // confirmation stays at 'reported'.
            const { recordSpy } = setup(
                {
                    collection_location_id: OTHER_LOCATION_ID,
                    route_chain: {
                        hops: [
                            { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: OTHER_LOCATION_ID, status: 'pending' },
                        ],
                    },
                },
                { _id: OTHER_LOCATION_ID, account_id: ACCOUNT_A, is_active: true }
            );
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A, LOCATION_ID)
            );
            expect(result.event.confirmation_state).toBe('reported');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('reported');
        });

        it('admin with default_location_id supplied as a populated doc (with _id) still resolves to confirmed when ids match', async () => {
            const { recordSpy } = setup();
            const populatedMembershipDefault = { _id: LOCATION_ID, name: 'Damascus Hub' };
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A, populatedMembershipDefault)
            );
            expect(result.event.confirmation_state).toBe('confirmed');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('confirmed');
        });

        it('admin with default_location_id supplied as a raw mongoose ObjectId resolves to confirmed when ids match', async () => {
            const mongoose = require('mongoose');
            const { recordSpy } = setup();
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A, new mongoose.Types.ObjectId(LOCATION_ID))
            );
            expect(result.event.confirmation_state).toBe('confirmed');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('confirmed');
        });

        it('operations with no default_location_id records reported', async () => {
            const { recordSpy } = setup();
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                operationsContext(ACCOUNT_A, null)
            );
            expect(result.event.confirmation_state).toBe('reported');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('reported');
        });

        it('operations with default_location_id pointing at a DIFFERENT location than the shipment plan records reported', async () => {
            const { recordSpy } = setup(
                {
                    collection_location_id: OTHER_LOCATION_ID,
                    route_chain: {
                        hops: [
                            { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: OTHER_LOCATION_ID, status: 'pending' },
                        ],
                    },
                },
                { _id: OTHER_LOCATION_ID, account_id: ACCOUNT_A, is_active: true }
            );
            const result = await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                operationsContext(ACCOUNT_A, LOCATION_ID)
            );
            expect(result.event.confirmation_state).toBe('reported');
            const [, , opts] = recordSpy.mock.calls[0];
            expect(opts.confirmationStateOverride).toBe('reported');
        });
    });

    it('projection moves to ready_for_collection for a collection_location shipment transferred to its predetermined collection_location_id', async () => {
        // Default fixture is delivery_type='collection_location' with
        // collection_location_id === LOCATION_ID. transfer_to_location
        // executes that plan, so the projection close-out fires.
        setup();
        const result = await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_status).toBe('ready_for_collection');
    });

    it('projection sets current_holder to the location holder', async () => {
        setup();
        const result = await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_holder).toEqual({
            holder_type: 'location',
            location_id: LOCATION_ID,
        });
    });

    it('projection preserves current_account_id (location holder is non-account)', async () => {
        const { shipment } = setup();
        const result = await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(result.projection.current_account_id).toBe(shipment.current_account_id);
    });

    it('advances the route_chain inside the recordShipmentEvent transaction (typed location hop pending → active)', async () => {
        // The orchestrator pre-computes the advanced route_chain and
        // commits it via the afterProjectionWrite hook so the event,
        // projection, and route_chain mutation land in the same
        // transaction.
        const { recordSpy } = setup();
        await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        expect(recordSpy).toHaveBeenCalledTimes(1);
        const [, , opts] = recordSpy.mock.calls[0];
        expect(typeof opts.afterProjectionWrite).toBe('function');
        expect(shipmentsRepository.updateShipmentRouteChain).toHaveBeenCalledTimes(1);
        const [shipmentIdArg, hopsArg, optsArg] = shipmentsRepository.updateShipmentRouteChain.mock.calls[0];
        expect(shipmentIdArg).toBe(SHIPMENT_ID);
        expect(hopsArg).toEqual([
            {
                index: 0,
                type: 'location',
                account_id: ACCOUNT_A,
                location_id: LOCATION_ID,
                status: 'active',
                received_at: null,
            },
        ]);
        expect(optsArg).toEqual({ session: 'mock-session' });
    });

    it('completes the active sender hop and activates the matching location hop (account → location handoff)', async () => {
        // Pre-state: account A's hop is active (route owner already
        // received custody), location L's hop is the next pending step.
        // After transfer_to_location: account A's hop is completed,
        // location L's hop becomes active.
        setup({
            route_chain: {
                hops: [
                    { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-05T01:00:00Z') },
                    { index: 1, type: 'location', account_id: ACCOUNT_A, location_id: LOCATION_ID, status: 'pending' },
                ],
            },
        });
        await shipmentsService.performTransferToLocationAction(
            SHIPMENT_ID,
            {},
            adminContext(ACCOUNT_A)
        );
        const [, hopsArg] = shipmentsRepository.updateShipmentRouteChain.mock.calls[0];
        expect(hopsArg).toEqual([
            expect.objectContaining({ index: 0, type: 'account', account_id: ACCOUNT_A, status: 'completed' }),
            expect.objectContaining({ index: 1, type: 'location', account_id: ACCOUNT_A, location_id: LOCATION_ID, status: 'active' }),
        ]);
    });

    it('rejects when active account is unrelated (no standing)', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects when the actor account appears ONLY as a location-hop owner (location_hop.account_id does NOT grant account standing)', async () => {
        // ACCOUNT_OTHER owns the destination location's hop, but is
        // neither origin nor current controller and has no account hop
        // of its own. The location hop's account_id is target-
        // ownership metadata for the location, not custody authority,
        // so ACCOUNT_OTHER must have no standing.
        setup({
            origin_account_id: ACCOUNT_A,
            current_account_id: ACCOUNT_A,
            route_chain: {
                hops: [
                    { index: 0, type: 'location', account_id: ACCOUNT_OTHER, location_id: LOCATION_ID, status: 'pending' },
                ],
            },
        });
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_event_no_standing');
    });

    it('rejects when an account has standing but is NOT the current controller', async () => {
        setup({
            route_chain: {
                hops: [{ index: 0, type: 'account', account_id: ACCOUNT_OTHER, status: 'completed', received_at: new Date('2026-05-05') }],
            },
        });
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_OTHER)
            )
        ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
    });

    it('rejects an unsupported role (sender/operator/customer-style)', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ACCOUNT_A, account_type: 'logistics' },
                    user: { user_id: ADMIN_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'sender' },
                }
            )
        ).rejects.toThrow('shipment_transfer_to_location_role_invalid');
    });

    it('rejects driver who is not the current holder', async () => {
        setup({
            current_holder: { holder_type: 'driver', user_id: OTHER_DRIVER_USER_ID, acquired_at: new Date() },
        });
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                driverContext(ACCOUNT_A, DRIVER_USER_ID)
            )
        ).rejects.toThrow('shipment_transfer_to_location_role_invalid');
    });

    it('rejects driver with no active driver role on the controlling account', async () => {
        setup();
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                {
                    account: { _id: ACCOUNT_A, account_type: 'logistics' },
                    user: { user_id: DRIVER_USER_ID },
                    userRoles: [],
                    activeMembership: { role: 'driver' },
                }
            )
        ).rejects.toThrow('shipment_transfer_to_location_role_invalid');
    });

    it('rejects when status is not in_transit', async () => {
        setup({
            current_status: 'created',
            current_holder: { holder_type: 'account', account_id: ACCOUNT_A },
        });
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
    });

    it('rejects when shipment is not found', async () => {
        shipmentsRepository.findById.mockResolvedValue(null);
        await expect(
            shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            )
        ).rejects.toThrow('shipment_not_found');
    });

    describe('hostile body fields (body must be empty; client never selects a location)', () => {
        it('rejects a client-supplied location_id even if it would have matched the plan', async () => {
            setup();
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    { location_id: LOCATION_ID },
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_action_field_not_allowed');
        });

        it('rejects driver_user_id smuggling', async () => {
            setup();
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    { driver_user_id: DRIVER_USER_ID },
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_action_field_not_allowed');
        });

        it('rejects from_location_id smuggling', async () => {
            setup();
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    { from_location_id: OTHER_LOCATION_ID },
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_action_field_not_allowed');
        });

        it('rejects an account_id ownership-context smuggle', async () => {
            setup();
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    { account_id: ACCOUNT_OTHER },
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_action_field_not_allowed');
        });

        it('accepts empty body (`{}`) — body absence is the only acceptable shape', async () => {
            const { recordSpy } = setup();
            await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            );
            expect(recordSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('predetermined target derivation', () => {
        it('derives to_holder.location_id from the typed location hop on route_chain (not from collection_location_id or any client input)', async () => {
            // The route_chain's typed location hop names the route's
            // next location target. The recipient-collection
            // collection_location_id is intentionally a DIFFERENT id here
            // so the test proves derivation is route-plan driven.
            const { recordSpy } = setup({
                collection_location_id: LOCATION_ID,
                route_chain: {
                    hops: [
                        { index: 0, type: 'location', account_id: ACCOUNT_A, location_id: OTHER_LOCATION_ID, status: 'pending' },
                    ],
                },
            }, {
                _id: OTHER_LOCATION_ID,
                account_id: ACCOUNT_A,
                is_active: true,
            });
            await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            );
            const [, payload] = recordSpy.mock.calls[0];
            expect(payload.to_holder).toEqual({
                holder_type: 'location',
                location_id: OTHER_LOCATION_ID,
            });
        });

        it('rejects with not_eligible when route_chain has no pending location hop', async () => {
            setup({
                collection_location_id: null,
                delivery_type: 'to_address',
                route_chain: { hops: [] },
            });
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
        });

        it('rejects with not_eligible when the first pending hop is an account hop (cannot skip past earlier route step)', async () => {
            setup({
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_B, status: 'pending', received_at: null },
                        { index: 1, type: 'location', account_id: ACCOUNT_A, location_id: LOCATION_ID, status: 'pending' },
                    ],
                },
            });
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
        });

        it('rejects with not_eligible when current_holder is already a location (post-transfer repeat-loop guard)', async () => {
            setup({
                current_holder: { holder_type: 'location', location_id: LOCATION_ID, acquired_at: new Date() },
            });
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
        });
    });

    describe('location ownership defense-in-depth', () => {
        it('rejects when location_id resolves to a missing location', async () => {
            const { } = setup();
            locationsRepository.findById.mockResolvedValueOnce(null);
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_location_invalid');
        });

        it('rejects when the location is inactive', async () => {
            setup();
            locationsRepository.findById.mockResolvedValueOnce({
                _id: LOCATION_ID,
                account_id: ACCOUNT_A,
                is_active: false,
            });
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_location_invalid');
        });

        it('rejects when the location belongs to a different account (server-resolved — no client trust)', async () => {
            setup();
            locationsRepository.findById.mockResolvedValueOnce({
                _id: LOCATION_ID,
                account_id: ACCOUNT_OTHER,
                is_active: true,
            });
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_location_invalid');
        });
    });

    it('rejects when current_holder is missing (action-specific error key — does not leak transfer/report/confirm-* keys)', async () => {
        setup({ current_holder: null });
        let captured;
        try {
            await shipmentsService.performTransferToLocationAction(
                SHIPMENT_ID,
                {},
                adminContext(ACCOUNT_A)
            );
        } catch (err) {
            captured = err;
        }
        expect(captured).toBeDefined();
        expect(captured.message).not.toBe('shipment_transfer_to_account_not_eligible');
        expect(captured.message).not.toBe('shipment_report_delivered_not_eligible');
        expect(captured.message).not.toBe('shipment_confirm_delivery_not_eligible');
        expect(captured.message).not.toBe('shipment_confirm_collection_not_eligible');
        expect(captured.message).toBe('shipment_transfer_to_location_not_eligible');
    });
});

// Direct coverage for the two exclusion guards in
// `isTransferToLocationEligible`: post-partner-handoff (current_holder
// is a partner holder) and collection-location collection state. Both
// resolver and orchestrator must reject these shapes — the resolver
// returns null, the orchestrator throws shipment_transfer_to_location_not_eligible.
describe('exclusion guards', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe('post-partner-handoff (current_holder = partner)', () => {
        const PARTNER_ID = '507f1f77bcf86cd799439701';
        function buildPostPartnerHandoffShipment() {
            return buildOwnNetworkInTransitShipment({
                current_holder: { holder_type: 'partner', partner_id: PARTNER_ID, acquired_at: new Date() },
                partner_id: PARTNER_ID,
                route_chain: { hops: [] },
            });
        }

        it('resolver does NOT surface transfer_to_location', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPostPartnerHandoffShipment(),
                ...adminContext(ACCOUNT_A),
            });
            expect(action?.key).not.toBe('transfer_to_location');
        });

        it('orchestrator rejects with shipment_transfer_to_location_not_eligible', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildPostPartnerHandoffShipment());
            locationsRepository.findById.mockResolvedValue(buildOwnedActiveLocation());
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
        });
    });

    describe('collection-location collection state (isCollectionLocationState true)', () => {
        // Final-hop active received_at set on a collection_location shipment
        // — the canonical collection shape from the route-chain helper.
        // Status may still read in_transit (stale pre-projection) or
        // ready_for_collection (post-projection); the predicate guards
        // against both.
        function buildPickupLocationCollectionShipment(overrides = {}) {
            return buildOwnNetworkInTransitShipment({
                delivery_type: 'collection_location',
                current_status: 'in_transit',
                current_holder: { holder_type: 'account', account_id: ACCOUNT_A, acquired_at: new Date() },
                route_chain: {
                    hops: [
                        { index: 0, type: 'account', account_id: ACCOUNT_A, status: 'active', received_at: new Date('2026-05-06T01:00:00Z') },
                    ],
                },
                collection_location_id: LOCATION_ID,
                ...overrides,
            });
        }

        it('resolver does NOT surface transfer_to_location', () => {
            const action = shipmentsService.resolveShipmentNextAction({
                shipment: buildPickupLocationCollectionShipment(),
                ...adminContext(ACCOUNT_A),
            });
            expect(action?.key).not.toBe('transfer_to_location');
        });

        it('orchestrator rejects with shipment_transfer_to_location_not_eligible', async () => {
            shipmentsRepository.findById.mockResolvedValue(buildPickupLocationCollectionShipment());
            locationsRepository.findById.mockResolvedValue(buildOwnedActiveLocation());
            await expect(
                shipmentsService.performTransferToLocationAction(
                    SHIPMENT_ID,
                    {},
                    adminContext(ACCOUNT_A)
                )
            ).rejects.toThrow('shipment_transfer_to_location_not_eligible');
        });
    });
});
